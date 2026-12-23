// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1683: the administration journal can be checked (each line tied to the one
// before it), and the accounts file is compared with it.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { REAL_SECRETS, PROVIDERS_DIR, tempDir, writeClientsFile } = require('./helpers');
const { loadProviders } = require('../src/config');
const { createJournal, scan, tiedLine, tieOf, TIE_START, KINDS, BREAK_FOUND, MAX_BREAKS_LISTED } = require('../src/journal');
const {
  createAccounts, writeAtomically, stateOf, statesInJournal, differencesOf,
  ACCOUNTS_FILE, AUDIT_FILE, AUDIT_HEAD_FILE, MAX_DIFFERENCES_LISTED,
} = require('../src/accounts');
const { createMetrics } = require('../src/metrics');

const providers = loadProviders(PROVIDERS_DIR);
const AT = Date.parse('2026-12-23T20:00:00Z');
const TOTAL = Object.values(REAL_SECRETS).reduce((n, list) => n + list.length, 0);

// ── The journal alone ────────────────────────────────────────────────────────

function journalIn(dir = tempDir(), { logged = [], write = writeAtomically, maxBytes } = {}) {
  const file = path.join(dir, AUDIT_FILE);
  const headFile = path.join(dir, AUDIT_HEAD_FILE);
  let ms = AT;
  const journal = createJournal({ file, headFile, write, now: () => { ms += 1000; return ms; }, log: (entry) => logged.push(entry), maxBytes });
  return { journal, dir, file, headFile, logged };
}
const linesOf = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
const rewrite = (file, lines) => fs.writeFileSync(file, lines.map((l) => `${l}\n`).join(''));
// Five lines by a journal, and the journal that wrote them.
function five(options) {
  const made = journalIn(tempDir(), options);
  for (let i = 1; i <= 5; i += 1) made.journal.append({ by: 'admin@oscar.example', action: 'account_added', provider: 'alpha', clientId: `alpha.tst0${i}` });
  return made;
}
const summary = (check) => [check.state, check.breaks, check.first];

test('each line carries its place and a tie made of the tie before it and of what the line says', () => {
  const { journal, file, headFile, logged } = journalIn();
  const first = journal.append({ by: 'system', action: 'imported_clients_file', count: 3 });
  const second = journal.append({ by: 'a@oscar.example', action: 'account_added', provider: 'alpha', clientId: 'alpha.tst09' });
  const [one, two] = linesOf(file);
  const bodyOf = (line) => `${line.slice(0, line.lastIndexOf(',"tie":"'))}}`;
  assert.deepEqual([JSON.parse(one).seq, JSON.parse(two).seq], [1, 2]);
  assert.equal(JSON.parse(one).tie, tieOf(TIE_START, bodyOf(one)));
  assert.equal(JSON.parse(two).tie, tieOf(JSON.parse(one).tie, bodyOf(two)));
  assert.deepEqual([first, second], [{ seq: 1, tie: JSON.parse(one).tie }, { seq: 2, tie: JSON.parse(two).tie }]);
  assert.equal(JSON.parse(two).at, '2026-12-23T20:00:02.000Z');
  // The end is written down for the next start, and each line's place goes to the process's log.
  assert.deepEqual(JSON.parse(fs.readFileSync(headFile, 'utf8')), { format: 1, seq: 2, tie: second.tie });
  assert.deepEqual(logged, [
    { journal: { seq: 1, action: 'imported_clients_file', tie: first.tie } },
    { journal: { seq: 2, action: 'account_added', tie: second.tie } },
  ]);
});

test('a journal nobody touched holds, and a start goes on from its end', () => {
  const { journal, dir, file } = five();
  const check = journal.check();
  assert.deepEqual(summary(check), ['whole', 0, null]);
  assert.deepEqual([check.lines, check.before, check.tied, check.entries.length], [5, 0, 5, 5]);
  assert.equal(journal.started(), true);
  const again = journalIn(dir).journal;
  assert.equal(again.append({ by: 'system', action: 'x' }).seq, 6);
  assert.deepEqual(summary(again.check()), ['whole', 0, null]);
  assert.equal(linesOf(file).length, 6);
});

test('the lines of before the tie are counted, not checked; with none tied yet the check has not started', () => {
  const dir = tempDir();
  const file = path.join(dir, AUDIT_FILE);
  rewrite(file, ['{"at":"2026-10-23T08:32:45.684Z","by":"system","action":"imported_clients_file","count":24}', '{"at":"2026-10-24T17:40:19.045Z","by":"a@uic.example","action":"account_added","provider":"zeta","clientId":"x.y"}']);
  const { journal } = journalIn(dir);
  assert.equal(journal.started(), false);
  assert.deepEqual([journal.check().state, journal.check().before, journal.check().tied], ['not_started', 2, 0]);
  assert.equal(journal.append({ by: 'system', action: 'accounts_recorded', count: 40 }).seq, 1);
  const check = journal.check();
  assert.deepEqual([check.state, check.lines, check.before, check.tied, check.breaks], ['whole', 3, 2, 1, 0]);
  assert.equal(journalIn(tempDir()).journal.check().state, 'not_started');
});

test('a line removed, changed or moved shows, and the check names the first place', () => {
  const removed = five();
  rewrite(removed.file, linesOf(removed.file).filter((_, i) => i !== 2));
  assert.deepEqual(summary(removed.journal.check()), ['broken', 1, { line: 3, kind: 'missing' }]);

  const changed = five();
  rewrite(changed.file, linesOf(changed.file).map((l, i) => (i === 1 ? l.replace('alpha.tst02', 'alpha.tst99') : l)));
  assert.deepEqual(summary(changed.journal.check()), ['broken', 1, { line: 2, kind: 'changed' }]);

  const whoChanged = five();
  rewrite(whoChanged.file, linesOf(whoChanged.file).map((l, i) => (i === 3 ? l.replace('admin@oscar.example', 'other@oscar.example') : l)));
  assert.deepEqual(summary(whoChanged.journal.check()), ['broken', 1, { line: 4, kind: 'changed' }]);

  const moved = five();
  const [a, b, c, d, e] = linesOf(moved.file);
  rewrite(moved.file, [a, c, b, d, e]);
  const check = moved.journal.check();
  assert.equal(check.state, 'broken');
  assert.deepEqual(check.first, { line: 2, kind: 'missing' });
  assert.deepEqual(check.listed.map((x) => x.kind), ['missing', 'moved', 'missing']);
});

test('the first tied line changed shows, though no line before it says what it was', () => {
  const first = five();
  rewrite(first.file, linesOf(first.file).map((l, i) => (i === 0 ? l.replace('alpha.tst01', 'alpha.tst99') : l)));
  assert.deepEqual(summary(first.journal.check()), ['broken', 1, { line: 1, kind: 'changed' }]);
});

test('a line replaced by another that holds by itself breaks the line after it: a tie reads the tie before', () => {
  const made = five();
  const lines = linesOf(made.file);
  const before = JSON.parse(lines[1]);
  const { tie: _tie, seq: _seq, ...third } = JSON.parse(lines[2]);
  // The third line, rewritten by someone who knows how a line is tied.
  const forged = tiedLine({ ...third, clientId: 'alpha.other' }, 3, before.tie);
  rewrite(made.file, lines.map((l, i) => (i === 2 ? forged.text : l)));
  assert.deepEqual(summary(made.journal.check()), ['broken', 1, { line: 4, kind: 'changed' }]);
});

test('the first tied line removed, a line with no tie, a line that does not read: each is a break', () => {
  const noStart = five();
  rewrite(noStart.file, linesOf(noStart.file).slice(1));
  assert.deepEqual(noStart.journal.check().first, { line: 1, kind: 'start_missing' });

  const untied = five();
  const lines = linesOf(untied.file);
  rewrite(untied.file, [...lines.slice(0, 2), '{"at":"2026-12-23T20:00:09.000Z","by":"x","action":"account_added","provider":"alpha","clientId":"alpha.hand"}', ...lines.slice(2)]);
  assert.deepEqual(summary(untied.journal.check()), ['broken', 1, { line: 3, kind: 'untied' }]);

  const garbled = five();
  const text = linesOf(garbled.file);
  rewrite(garbled.file, [text[0], 'not a line of the journal', ...text.slice(1)]);
  assert.deepEqual(summary(garbled.journal.check()), ['broken', 1, { line: 2, kind: 'unreadable' }]);

  // A tied line whose own tie is carried inside what it says is not taken for a line of before.
  const forged = five();
  rewrite(forged.file, [...linesOf(forged.file), '{"at":"x","by":"x","action":"x","tie":"abc","seq":6}']);
  assert.equal(forged.journal.check().first.kind, 'unreadable');
});

test('lines removed at the end show while the simulator runs, and are written down at the next start', () => {
  const { journal, dir, file } = five();
  rewrite(file, linesOf(file).slice(0, 3));
  assert.deepEqual(summary(journal.check()), ['broken', 1, { line: 3, kind: 'end_removed' }]);

  // The next start: the journal ends before the place last written.
  const next = journalIn(dir).journal;
  const lines = linesOf(file).map((l) => JSON.parse(l));
  assert.equal(lines.length, 4);
  assert.deepEqual([lines[3].action, lines[3].kind, lines[3].from, lines[3].to, lines[3].seq, lines[3].by], [BREAK_FOUND, 'end_removed', 4, 5, 4, 'system']);
  assert.deepEqual(summary(next.check()), ['broken', 1, { line: 4, kind: 'end_removed' }]);
  // And it is still said after one more start, and after more lines.
  const later = journalIn(dir).journal;
  later.append({ by: 'system', action: 'x' });
  assert.deepEqual(summary(later.check()), ['broken', 1, { line: 4, kind: 'end_removed' }]);
  assert.equal(linesOf(file).filter((l) => l.includes(BREAK_FOUND)).length, 1);
});

test('the whole journal removed shows at the next start too', () => {
  const { dir, file } = five();
  fs.rmSync(file);
  const next = journalIn(dir).journal;
  const [line] = linesOf(file).map((l) => JSON.parse(l));
  assert.deepEqual([line.action, line.kind, line.from, line.to, line.seq], [BREAK_FOUND, 'end_removed', 1, 5, 1]);
  assert.equal(next.check().state, 'broken');
});

test('lines added outside the simulator show, with ties that hold too', () => {
  const { journal, file } = five();
  const lines = linesOf(file);
  const last = JSON.parse(lines[4]);
  const outside = tiedLine({ at: '2026-12-23T21:00:00.000Z', by: 'admin@oscar.example', action: 'account_added', provider: 'alpha', clientId: 'alpha.hand' }, 6, last.tie);
  rewrite(file, [...lines, outside.text]);
  assert.deepEqual(scan(fs.readFileSync(file, 'utf8')).breaks, []);
  assert.deepEqual(summary(journal.check()), ['broken', 1, { line: 6, kind: 'end_added' }]);
  // The simulator's own next line takes the same place: the two cannot both hold.
  journal.append({ by: 'system', action: 'x' });
  const check = journal.check();
  assert.equal(check.state, 'broken');
  assert.deepEqual(check.first, { line: 7, kind: 'moved' });
});

test('the last line replaced by another that holds shows: while running, and at the next start', () => {
  const { journal, dir, file } = five();
  const lines = linesOf(file);
  const other = tiedLine({ at: '2026-12-23T20:00:05.000Z', by: 'admin@oscar.example', action: 'account_deleted', provider: 'alpha', clientId: 'alpha.tst05' }, 5, JSON.parse(lines[3]).tie);
  rewrite(file, [...lines.slice(0, 4), other.text]);
  assert.deepEqual(summary(journal.check()), ['broken', 1, { line: 5, kind: 'changed' }]);
  const next = journalIn(dir).journal;
  const written = JSON.parse(linesOf(file)[5]);
  assert.deepEqual([written.action, written.kind, written.from, written.to], [BREAK_FOUND, 'changed', 5, 5]);
  assert.deepEqual(next.check().first, { line: 6, kind: 'changed' });
});

test('tied lines whose end was not written down, or was written in a form the simulator does not read: the next start says so', () => {
  for (const damage of [(headFile) => fs.rmSync(headFile), (headFile) => fs.writeFileSync(headFile, '{'), (headFile) => fs.writeFileSync(headFile, JSON.stringify({ format: 2, seq: 5, tie: 'x' }))]) {
    const made = five();
    damage(made.headFile);
    // While it runs the simulator knows the end itself.
    assert.equal(made.journal.check().state, 'whole');
    const again = journalIn(made.dir);
    const last = JSON.parse(linesOf(made.file).at(-1));
    assert.deepEqual([last.action, last.kind, last.from, last.to, last.seq], [BREAK_FOUND, 'end_unknown', 5, 5, 6]);
    assert.deepEqual(summary(again.journal.check()), ['broken', 1, { line: 6, kind: 'end_unknown' }]);
  }
  // A journal that ties nothing has no end to write down: nothing is said.
  const empty = journalIn();
  fs.writeFileSync(empty.file, '{"at":"2026-11-20T17:22:05.952Z","by":"a@uic.example","action":"account_added"}\n');
  assert.deepEqual(summary(journalIn(empty.dir).journal.check()), ['not_started', 0, null]);
  assert.equal(linesOf(empty.file).length, 1);
});

test('a journal past the size a check reads is said unreadable, and its lines go on from the end written down', () => {
  const made = five();
  const size = fs.statSync(made.file).size;
  assert.equal(journalIn(made.dir, { maxBytes: size }).journal.check().state, 'whole');
  const small = journalIn(made.dir, { maxBytes: size - 1 });
  assert.deepEqual(summary(small.journal.check()), ['unreadable', 1, null]);
  assert.equal(small.journal.append({ by: 'a@oscar.example', action: 'admin_key_refused' }).seq, 6);
  // Read whole again, it holds: the line written meanwhile is at its place.
  assert.equal(journalIn(made.dir).journal.check().state, 'whole');
});

test('a process stopped between its two writes is not a break: the journal goes one line further than its end written down', () => {
  const { dir, file, headFile } = five();
  const lines = linesOf(file).map((l) => JSON.parse(l));
  fs.writeFileSync(headFile, `${JSON.stringify({ format: 1, seq: 4, tie: lines[3].tie })}\n`);
  const next = journalIn(dir).journal;
  assert.deepEqual(summary(next.check()), ['whole', 0, null]);
  assert.equal(next.append({ by: 'system', action: 'x' }).seq, 6);
  assert.equal(linesOf(file).length, 6);
});

test('an end that cannot be written down does not lose the line; a journal that cannot be read is said unreadable', () => {
  const logged = [];
  const { journal, file } = five({ logged, write: () => { throw Object.assign(new Error('no room'), { code: 'ENOSPC' }); } });
  assert.equal(linesOf(file).length, 5);
  assert.equal(logged.filter((l) => l.journalHeadError === 'ENOSPC').length, 5);
  assert.deepEqual(summary(journal.check()), ['whole', 0, null]);

  const dir = tempDir();
  fs.mkdirSync(path.join(dir, AUDIT_FILE));
  const check = journalIn(dir).journal.check();
  assert.deepEqual([check.state, check.breaks, check.tied], ['unreadable', 1, 0]);
});

test('a break an earlier start wrote down is one of the kinds a break has; the report lists so many', () => {
  const { journal, file } = five();
  const last = JSON.parse(linesOf(file)[4]);
  const odd = tiedLine({ at: 'x', by: 'system', action: BREAK_FOUND, kind: 'anything else' }, 6, last.tie);
  fs.appendFileSync(file, `${odd.text}\n`);
  assert.equal(scan(fs.readFileSync(file, 'utf8')).breaks[0].kind, 'changed');
  assert.equal(KINDS.includes('end_removed') && KINDS.includes('changed'), true);
  const many = Array.from({ length: MAX_BREAKS_LISTED + 5 }, () => 'not a line');
  rewrite(file, many);
  const check = journal.check();
  assert.deepEqual([check.breaks >= MAX_BREAKS_LISTED + 5, check.listed.length], [true, MAX_BREAKS_LISTED]);
});

// ── The accounts against the journal ─────────────────────────────────────────

function accountsIn(dataDir = tempDir(), clientsFile = writeClientsFile(REAL_SECRETS)) {
  let ms = AT;
  return { dataDir, accounts: createAccounts({ dataDir, providers, clientsFile, now: () => { ms += 1000; return ms; } }) };
}
const journalLines = (dataDir) => linesOf(path.join(dataDir, AUDIT_FILE)).map((l) => JSON.parse(l));
const accountsFile = (dataDir) => path.join(dataDir, ACCOUNTS_FILE);
// The accounts file changed by hand, as someone with the data folder would.
function byHand(dataDir, change) {
  const stored = JSON.parse(fs.readFileSync(accountsFile(dataDir), 'utf8'));
  change(stored.providers);
  fs.writeFileSync(accountsFile(dataDir), JSON.stringify(stored, null, 2));
}
const found = (check) => check.accounts.differences.map((d) => `${d.kind} ${d.provider}/${d.clientId}`);
const SOME_DIGEST = 'ab'.repeat(32);

test('a first start writes the accounts down with the import: the journal holds, every account has its line', () => {
  const { dataDir, accounts } = accountsIn();
  const [line, ...others] = journalLines(dataDir);
  assert.deepEqual(others, []);
  assert.deepEqual([line.action, line.count, line.seq, Object.keys(line.states).length], ['imported_clients_file', TOTAL, 1, TOTAL]);
  const check = accounts.lastCheck();
  assert.deepEqual([check.journal.state, check.journal.tied, check.journal.breaks, check.journal.first], ['whole', 1, 0, null]);
  assert.deepEqual(check.accounts, { readable: true, compared: TOTAL, counts: { no_line: 0, changed: 0, missing: 0 }, differences: [] });
  assert.equal(check.checkedAt, new Date(Date.parse(check.checkedAt)).toISOString());
});

test('a data folder of before: the accounts are written down once, at the first start that ties the journal', () => {
  const { dataDir } = accountsIn();
  // As an earlier version left it: lines without a tie, and no end written down.
  const untied = journalLines(dataDir).map(({ tie: _tie, seq: _seq, states: _states, ...line }) => JSON.stringify(line));
  rewrite(path.join(dataDir, AUDIT_FILE), [...untied, '{"at":"2026-11-20T17:22:05.952Z","by":"a@uic.example","action":"account_added","provider":"gamma","clientId":"TOP_Gamma_API"}']);
  fs.rmSync(path.join(dataDir, AUDIT_HEAD_FILE));

  const upgraded = accountsIn(dataDir).accounts;
  const lines = journalLines(dataDir);
  assert.deepEqual(lines.map((l) => [l.action, l.seq]), [['imported_clients_file', undefined], ['account_added', undefined], ['accounts_recorded', 1]]);
  assert.deepEqual([lines[2].by, lines[2].count, Object.keys(lines[2].states).length], ['system', TOTAL, TOTAL]);
  const check = upgraded.lastCheck();
  assert.deepEqual([check.journal.state, check.journal.before, check.journal.tied], ['whole', 2, 1]);
  assert.deepEqual(check.accounts.counts, { no_line: 0, changed: 0, missing: 0 });

  // Never a second time: a later start writes nothing, whatever the accounts are then.
  byHand(dataDir, (p) => { p.alpha[0].secretSha256 = SOME_DIGEST; });
  const later = accountsIn(dataDir).accounts;
  assert.equal(journalLines(dataDir).length, 3);
  assert.deepEqual(found(later.lastCheck()), [`changed alpha/${REAL_SECRETS.alpha[0].client_id}`]);
});

test('every change made through the simulator leaves the accounts as the journal says', () => {
  const { dataDir, accounts } = accountsIn();
  const clean = () => assert.deepEqual([accounts.check().journal.state, found(accounts.check())], ['whole', []]);
  const added = accounts.add('beta', { clientId: 'beta.new' }, 'a@oscar.example');
  clean();
  accounts.resetSecret('beta', 'beta.new', 'a@oscar.example');
  clean();
  accounts.setSubscriptionKey('beta', 'beta.new', { alone: false }, 'a@oscar.example');
  clean();
  accounts.setSubscriptionKey('beta', 'beta.new', { alone: true }, 'a@oscar.example');
  clean();
  accounts.removeSubscriptionKey('beta', 'beta.new', 'a@oscar.example');
  clean();
  accounts.remove('beta', 'beta.new', 'a@oscar.example');
  clean();
  // Each line about an account carries the state it left, and no secret.
  const lines = journalLines(dataDir).slice(1);
  assert.deepEqual(lines.map((l) => l.action), ['account_added', 'secret_reset', 'subscription_key_set', 'subscription_key_set', 'subscription_key_removed', 'account_deleted']);
  assert.equal(lines.slice(0, 5).every((l) => /^[0-9a-f]{32}$/.test(l.state)), true);
  // Four states for five lines: with its key removed, the account is as its new secret left it.
  assert.equal(new Set(lines.slice(0, 5).map((l) => l.state)).size, 4);
  assert.equal(lines[4].state, lines[1].state);
  assert.equal(lines[5].state, undefined);
  assert.equal(fs.readFileSync(path.join(dataDir, AUDIT_FILE), 'utf8').includes(added.clientSecret), false);
});

test('an account added, changed or removed by hand in the accounts file is named, with what differs', () => {
  const { dataDir, accounts } = accountsIn();
  const [first, second, third] = REAL_SECRETS.alpha.map((c) => c.client_id);
  byHand(dataDir, (p) => {
    p.alpha.push({ clientId: 'alpha.by-hand', secretSha256: SOME_DIGEST, createdAt: AT });
    p.alpha.find((a) => a.clientId === first).secretSha256 = SOME_DIGEST;
    p.alpha.find((a) => a.clientId === second).subscriptionKeySha256 = SOME_DIGEST;
    p.alpha = p.alpha.filter((a) => a.clientId !== third);
  });
  const check = accounts.check();
  assert.deepEqual(found(check).sort(), [`changed alpha/${first}`, `changed alpha/${second}`, `missing alpha/${third}`, 'no_line alpha/alpha.by-hand'].sort());
  assert.deepEqual(check.accounts.counts, { no_line: 1, changed: 2, missing: 1 });
  assert.equal(check.accounts.compared, TOTAL);
  // The journal itself was not touched.
  assert.equal(check.journal.state, 'whole');
  // Names only: no digest of a secret, no state.
  const text = JSON.stringify(check);
  assert.equal(text.includes(SOME_DIGEST) || /[0-9a-f]{32}/.test(text), false);
});

test('a key set alone, or the date an account was made, changed by hand is a change too', () => {
  const { dataDir, accounts } = accountsIn();
  const id = REAL_SECRETS.alpha[0].client_id;
  accounts.setSubscriptionKey('alpha', id, { alone: false }, 'a@oscar.example');
  byHand(dataDir, (p) => { p.alpha.find((a) => a.clientId === id).keyOnly = true; });
  assert.deepEqual(found(accounts.check()), [`changed alpha/${id}`]);
  byHand(dataDir, (p) => { const a = p.alpha.find((x) => x.clientId === id); delete a.keyOnly; a.createdAt += 1; });
  assert.deepEqual(found(accounts.check()), [`changed alpha/${id}`]);
});

test('what was changed by hand is explained again once it is changed through the simulator', () => {
  const { dataDir } = accountsIn();
  const id = REAL_SECRETS.delta[0].client_id;
  byHand(dataDir, (p) => {
    p.delta.find((a) => a.clientId === id).secretSha256 = SOME_DIGEST;
    p.delta.push({ clientId: 'delta.by-hand', secretSha256: SOME_DIGEST, createdAt: AT });
  });
  const { accounts } = accountsIn(dataDir);
  assert.deepEqual(found(accounts.lastCheck()), ['no_line delta/delta.by-hand', `changed delta/${id}`].sort((a, b) => a.split(' ')[1].localeCompare(b.split(' ')[1])));
  accounts.resetSecret('delta', id, 'a@oscar.example');
  accounts.remove('delta', 'delta.by-hand', 'a@oscar.example');
  assert.deepEqual(found(accounts.check()), []);
});

test('an accounts file that does not read is said, and nothing is compared', () => {
  const { dataDir, accounts } = accountsIn();
  fs.writeFileSync(accountsFile(dataDir), '{ not an accounts file');
  const check = accounts.check();
  assert.deepEqual(check.accounts, { readable: false, compared: 0, counts: { no_line: 0, changed: 0, missing: 0 }, differences: [] });
});

test('a journal line removed makes the journal broken, and the accounts are still compared with what is left', () => {
  const { dataDir, accounts } = accountsIn();
  accounts.add('beta', { clientId: 'beta.one' }, 'a@oscar.example');
  accounts.add('beta', { clientId: 'beta.two' }, 'a@oscar.example');
  const file = path.join(dataDir, AUDIT_FILE);
  rewrite(file, linesOf(file).filter((l) => !l.includes('beta.one')));
  const check = accounts.check();
  assert.deepEqual([check.journal.state, check.journal.first], ['broken', { line: 2, kind: 'missing' }]);
  assert.deepEqual(found(check), ['no_line beta/beta.one']);
});

// The guide's way out of a break (OSCAR - OSDM Simulator, "The journal and the
// accounts are checked"): the journal and its end are both put aside.
test('a broken journal put aside with its end starts again: the accounts are written down as they are, and it holds', () => {
  const { dataDir, accounts } = accountsIn();
  accounts.add('beta', { clientId: 'beta.one' }, 'a@oscar.example');
  accounts.add('beta', { clientId: 'beta.two' }, 'a@oscar.example');
  const file = path.join(dataDir, AUDIT_FILE);
  const headFile = path.join(dataDir, AUDIT_HEAD_FILE);
  rewrite(file, linesOf(file).filter((l) => !l.includes('beta.one')));
  // A start does not mend it: the break is still said.
  assert.equal(accountsIn(dataDir).accounts.lastCheck().journal.state, 'broken');

  fs.renameSync(file, `${file}.aside`);
  fs.renameSync(headFile, `${headFile}.aside`);
  const again = accountsIn(dataDir).accounts;
  const lines = journalLines(dataDir);
  assert.deepEqual(lines.map((l) => [l.action, l.seq, l.count]), [['accounts_recorded', 1, TOTAL + 2]]);
  const check = again.lastCheck();
  assert.deepEqual([check.journal.state, check.journal.before, check.journal.tied, check.journal.breaks], ['whole', 0, 1, 0]);
  assert.deepEqual(check.accounts.counts, { no_line: 0, changed: 0, missing: 0 });
});

test('the journal put aside without its end is a break again: the end says lines are gone', () => {
  const { dataDir } = accountsIn();
  const file = path.join(dataDir, AUDIT_FILE);
  fs.renameSync(file, `${file}.aside`);
  const check = accountsIn(dataDir).accounts.lastCheck();
  assert.deepEqual([check.journal.state, journalLines(dataDir).map((l) => [l.action, l.kind])], ['broken', [['journal_break_found', 'end_removed']]]);
});

test('the journal as an administrator reads it holds neither tie nor state; the differences named have a ceiling', () => {
  const { accounts } = accountsIn();
  accounts.add('beta', { clientId: 'beta.new' }, 'a@oscar.example');
  const [last, first] = accounts.auditTail();
  assert.deepEqual(Object.keys(last).sort(), ['action', 'at', 'by', 'clientId', 'provider', 'seq']);
  assert.deepEqual(Object.keys(first).sort(), ['action', 'at', 'by', 'count', 'seq']);

  const states = Object.fromEntries(Array.from({ length: MAX_DIFFERENCES_LISTED + 30 }, (_, i) => [`alpha/alpha.x${i}`, 'a'.repeat(32)]));
  assert.equal(differencesOf(states, new Map()).length, MAX_DIFFERENCES_LISTED + 30);
  // The check counts them all and names so many.
  const many = accountsIn();
  byHand(many.dataDir, (p) => { for (let i = 0; i < MAX_DIFFERENCES_LISTED + 30; i += 1) p.alpha.push({ clientId: `alpha.x${i}`, secretSha256: SOME_DIGEST, createdAt: 1 }); });
  const check = many.accounts.check();
  assert.deepEqual([check.accounts.counts.no_line, check.accounts.differences.length], [MAX_DIFFERENCES_LISTED + 30, MAX_DIFFERENCES_LISTED]);
});

test('the states the journal leaves: a line for all replaces what was known, a line for one changes one, a deletion removes it', () => {
  const known = statesInJournal([
    { action: 'imported_clients_file', states: { 'alpha/a': 's1', 'alpha/b': 's2' } },
    { action: 'account_added', provider: 'beta', clientId: 'c', state: 's3' },
    { action: 'secret_reset', provider: 'alpha', clientId: 'a', state: 's4' },
    { action: 'account_deleted', provider: 'alpha', clientId: 'b' },
    { action: 'admin_key_refused', address: '203.0.113.7' },
    { action: 'subscription_key_set', provider: 'beta', clientId: 'c' },
  ]);
  assert.deepEqual([...known], [['alpha/a', 's4'], ['beta/c', 's3']]);
  const later = statesInJournal([{ action: 'account_added', provider: 'beta', clientId: 'c', state: 's3' }, { action: 'accounts_recorded', states: { 'alpha/a': 's1' } }]);
  assert.deepEqual([...later], [['alpha/a', 's1']]);
  assert.deepEqual(differencesOf({ 'alpha/a': 's1', 'alpha/n': 'x', 'beta/c': 'other' }, new Map([['alpha/a', 's1'], ['beta/c', 's3'], ['beta/gone', 's9']])), [
    { provider: 'alpha', clientId: 'n', kind: 'no_line' }, { provider: 'beta', clientId: 'c', kind: 'changed' }, { provider: 'beta', clientId: 'gone', kind: 'missing' },
  ]);
  // They are named by provider and name, whatever the order they were found in: a missing account is found last.
  assert.deepEqual(differencesOf({ 'beta/z': 'new', 'beta/c': 'other' }, new Map([['beta/c', 's3'], ['alpha/gone', 's9']])), [
    { provider: 'alpha', clientId: 'gone', kind: 'missing' }, { provider: 'beta', clientId: 'c', kind: 'changed' }, { provider: 'beta', clientId: 'z', kind: 'no_line' },
  ]);
});

test('the state of an account tells apart its secret, its key, how the key is sent and when it was made', () => {
  const base = { digest: Buffer.from('11'.repeat(32), 'hex'), createdAt: 5 };
  const states = [
    stateOf(base),
    stateOf({ ...base, digest: Buffer.from('22'.repeat(32), 'hex') }),
    stateOf({ ...base, keyDigest: Buffer.from('33'.repeat(32), 'hex') }),
    stateOf({ ...base, keyDigest: Buffer.from('33'.repeat(32), 'hex'), keyOnly: true }),
    stateOf({ ...base, createdAt: 6 }),
  ];
  assert.equal(new Set(states).size, 5);
  assert.equal(states.every((s) => /^[0-9a-f]{32}$/.test(s)), true);
  assert.equal(stateOf(base), stateOf({ ...base }));
});

// ── What goes with the metrics ───────────────────────────────────────────────

test('the last check goes with the metrics as numbers; without accounts, nothing', () => {
  const quiet = { readFile: () => { throw new Error('none'); }, statfs: () => { throw new Error('none'); }, eventLoop: {} };
  const without = createMetrics({ version: '0.0.0', ...quiet });
  assert.equal(Object.hasOwn(without.snapshot(), 'journal'), false);

  const { dataDir, accounts } = accountsIn();
  const metrics = createMetrics({ version: '0.0.0', ...quiet });
  metrics.watchJournal(() => accounts.lastCheck());
  assert.deepEqual(metrics.snapshot().journal, {
    state: 'whole', breaks: 0, tied: 1, checkedAtSeconds: Date.parse(accounts.lastCheck().checkedAt) / 1000,
    accounts: { compared: TOTAL, readable: true, no_line: 0, changed: 0, missing: 0 },
  });
  byHand(dataDir, (p) => { p.alpha[0].secretSha256 = SOME_DIGEST; });
  accounts.check();
  assert.equal(metrics.snapshot().journal.accounts.changed, 1);
  // A check that cannot be read leaves the rest of the snapshot as it is.
  metrics.watchJournal(() => { throw new Error('no'); });
  assert.equal(Object.hasOwn(metrics.snapshot(), 'journal'), false);
});
