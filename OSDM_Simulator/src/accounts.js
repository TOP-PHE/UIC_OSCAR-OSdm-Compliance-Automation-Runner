// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * accounts.js — the providers' client accounts, kept in a file the simulator
 * writes (#930).
 *
 * With a data folder (`SIM_DATA_DIR`), the accounts are in
 * `<data>/accounts.json` and an administrator changes them while the
 * simulator runs: a new account, a deleted one or a new secret takes effect at
 * once, and the bookings and tokens of the other accounts stay. On the first
 * start the file does not exist yet and is made from the clients file.
 *
 * The file holds the SHA-256 of each secret, never the secret: a new secret is
 * answered once, to whoever asked for it, and is then nowhere. The digests are
 * the same as the clients file's (`config.js`), so the token endpoint and the
 * Bearer check read `clients` as before; this module changes that Map in
 * place.
 *
 * Every change is a line of `<data>/audit.log`: when, who, what, never a
 * secret.
 *
 * #1683: the journal's lines are tied to one another (journal.js), and each
 * line about an account carries the account's `state` after the change, a
 * digest of what the accounts file holds of it. So the accounts can be
 * compared with the journal: an account the file holds with no line for it,
 * or in another state than its last line says, or one the journal holds and
 * the file does not, was changed outside the simulator. `check()` says so, at
 * the start, once a day (server.js) and when an administrator reads the
 * journal.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ConfigError, CLIENT_ID, clientsOf, subscriptionKeysOf, keyOnlyIdsOf, readJson } = require('./config');
const { createJournal } = require('./journal');

const FORMAT = 1;
const MAX_ACCOUNTS_PER_PROVIDER = 500;
const ACCOUNTS_FILE = 'accounts.json';
const AUDIT_FILE = 'audit.log';
const AUDIT_HEAD_FILE = 'audit.head';
// The differences the comparison names; the others are counted.
const MAX_DIFFERENCES_LISTED = 200;
// The lines that say every account's state at once, and those that say one's.
const ALL_STATES = new Set(['imported_clients_file', 'accounts_recorded']);
const ONE_STATE = new Set(['account_added', 'secret_reset', 'subscription_key_set', 'subscription_key_removed']);
// The audit is read from its end: the last 256 kB hold far more lines than a page shows.
const AUDIT_TAIL_BYTES = 256 * 1024;
// The kinds of account the naming of make-clients.js knows (#585).
const KINDS = new Set(['tst', 'tstmgr']);

class AccountError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const digest = (text) => crypto.createHash('sha256').update(text, 'utf8').digest();
const newSecret = () => crypto.randomBytes(32).toString('hex');
const SHA256_HEX = /^[0-9a-f]{64}$/;
const isTime = (v) => Number.isInteger(v) && v >= 0;

// Write a file so that a reader sees the old content or the new, never half.
function writeAtomically(file, text) {
  const temp = `${file}.tmp.${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(temp, text, { mode: 0o600 });
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* the error that matters is the one thrown below */ }
    throw error;
  }
}

const isDigest = (value) => typeof value === 'string' && SHA256_HEX.test(value);

// One entry of the accounts file holds every member it must, each valid.
function isAccountEntry(entry) {
  return Boolean(entry) && typeof entry.clientId === 'string' && CLIENT_ID.test(entry.clientId)
    && isDigest(entry.secretSha256)
    && isTime(entry.createdAt)
    // #1624: the SHA-256 of its subscription key, when it holds one.
    && (entry.subscriptionKeySha256 === undefined || isDigest(entry.subscriptionKeySha256))
    // #1624 part B: it sends its key alone; it needs one.
    && (entry.keyOnly === undefined || (entry.keyOnly === true && entry.subscriptionKeySha256 !== undefined));
}

// The account kept in memory for an entry of the accounts file.
function accountOfEntry(entry) {
  return {
    digest: Buffer.from(entry.secretSha256, 'hex'),
    createdAt: entry.createdAt,
    ...(entry.subscriptionKeySha256 ? { keyDigest: Buffer.from(entry.subscriptionKeySha256, 'hex') } : {}),
    ...(entry.keyOnly ? { keyOnly: true } : {}),
  };
}

/**
 * #1683: what the accounts file holds of an account, as one digest: it tells
 * two states apart and says nothing usable of the secret or the key, of which
 * the file itself holds only the SHA-256.
 */
function stateOf(account) {
  const parts = [account.digest.toString('hex'), account.keyDigest ? account.keyDigest.toString('hex') : '', account.keyOnly ? '1' : '0', String(account.createdAt)];
  return crypto.createHash('sha256').update(`account-state-v1|${parts.join('|')}`, 'utf8').digest('hex').slice(0, 32);
}

const accountKey = (provider, clientId) => `${provider}/${clientId}`;

/** Every account's state, by "provider/clientId". */
function statesOf(accounts) {
  const states = {};
  for (const [key, byId] of [...accounts].sort(([a], [b]) => a.localeCompare(b))) {
    for (const [clientId, account] of [...byId].sort(([a], [b]) => a.localeCompare(b))) states[accountKey(key, clientId)] = stateOf(account);
  }
  return states;
}

/**
 * The states the journal's tied lines leave, taken a line at a time in their
 * order (#1723: the journal is not kept whole): `take(entry)`, then
 * `states()`, "provider/clientId" → state.
 */
function journalStates() {
  let known = new Map();
  function take(entry) {
    if (ALL_STATES.has(entry.action) && entry.states && typeof entry.states === 'object') {
      known = new Map(Object.entries(entry.states).filter(([, state]) => typeof state === 'string'));
    } else if (typeof entry.provider === 'string' && typeof entry.clientId === 'string') {
      const key = accountKey(entry.provider, entry.clientId);
      if (entry.action === 'account_deleted') known.delete(key);
      else if (ONE_STATE.has(entry.action) && typeof entry.state === 'string') known.set(key, entry.state);
    }
  }
  return { take, states: () => known };
}

/** The same for entries already in hand. */
function statesInJournal(entries) {
  const left = journalStates();
  for (const entry of entries) left.take(entry);
  return left.states();
}

/**
 * The accounts against the journal. `kind`: `no_line` (the file holds an
 * account the journal has no line for), `changed` (its state is not the one
 * of its last line), `missing` (the journal holds it, the file does not).
 */
function differencesOf(states, known) {
  const found = [];
  for (const [key, state] of Object.entries(states)) {
    if (!known.has(key)) found.push({ key, kind: 'no_line' });
    else if (known.get(key) !== state) found.push({ key, kind: 'changed' });
  }
  for (const key of known.keys()) if (!Object.hasOwn(states, key)) found.push({ key, kind: 'missing' });
  found.sort((a, b) => a.key.localeCompare(b.key));
  return found.map(({ key, kind }) => {
    const cut = key.indexOf('/');
    return { provider: key.slice(0, cut), clientId: key.slice(cut + 1), kind };
  });
}

// #1631: what an account sends besides its token, as the accounts list says it.
function keyStateOf(account) {
  if (!account.keyDigest) return 'none';
  return account.keyOnly ? 'alone' : 'withToken';
}

// The accounts file, checked entry by entry: a file that is wrong stops the
// start, as a wrong clients file does.
function readAccountsFile(file, providers) {
  const raw = readJson(file, 'the accounts file');
  if (raw?.format !== FORMAT || !raw.providers || typeof raw.providers !== 'object' || Array.isArray(raw.providers)) {
    throw new ConfigError(`the accounts file is not an accounts file of format ${FORMAT} (${file})`);
  }
  const accounts = new Map();
  for (const [key, list] of Object.entries(raw.providers)) {
    if (!providers.has(key)) throw new ConfigError(`the accounts file names an unknown provider: "${key}"`);
    if (!Array.isArray(list)) throw new ConfigError(`accounts of "${key}": must be a list`);
    const byId = new Map();
    for (const entry of list) {
      if (!isAccountEntry(entry)) throw new ConfigError(`accounts of "${key}": an entry is missing a member or holds one that is not valid`);
      if (byId.has(entry.clientId)) throw new ConfigError(`accounts of "${key}": client_id "${entry.clientId}" appears twice`);
      byId.set(entry.clientId, accountOfEntry(entry));
    }
    accounts.set(key, byId);
  }
  return accounts;
}

// The accounts of a clients file, for the first start with a data folder.
function importClientsFile(file, providers, at) {
  const raw = readJson(file, 'the clients file');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ConfigError('the clients file must be an object keyed by provider');
  const accounts = new Map();
  for (const [key, list] of Object.entries(raw)) {
    if (!providers.has(key)) throw new ConfigError(`the clients file names an unknown provider: "${key}"`);
    const byId = new Map();
    const keys = subscriptionKeysOf(key, list);
    const keyOnly = keyOnlyIdsOf(key, list);
    for (const [id, d] of clientsOf(key, list)) {
      byId.set(id, {
        digest: d, createdAt: at,
        ...(keys.has(id) ? { keyDigest: keys.get(id) } : {}),
        ...(keyOnly.has(id) ? { keyOnly: true } : {}),
      });
    }
    accounts.set(key, byId);
  }
  return accounts;
}

// The accounts file's text.
function serialise(state) {
  const out = {};
  for (const [key, byId] of [...state].sort(([a], [b]) => a.localeCompare(b))) {
    out[key] = [...byId].map(([clientId, a]) => ({
      clientId, secretSha256: a.digest.toString('hex'), createdAt: a.createdAt,
      ...(a.keyDigest ? { subscriptionKeySha256: a.keyDigest.toString('hex') } : {}),
      ...(a.keyOnly ? { keyOnly: true } : {}),
    }));
  }
  return `${JSON.stringify({ format: FORMAT, providers: out }, null, 2)}\n`;
}

// The next free "<provider>.<kind>NN", in the naming of make-clients.js.
function nextId(key, kind, byId) {
  for (let n = 1; n <= MAX_ACCOUNTS_PER_PROVIDER; n += 1) {
    const id = `${key}.${kind}${String(n).padStart(2, '0')}`;
    if (!byId.has(id)) return id;
  }
  throw new AccountError(409, 'TOO_MANY_ACCOUNTS', 'No free account name is left for this provider.');
}

/**
 * The accounts of a data folder. `clientsFile` is read only when the folder
 * holds no accounts file yet; it may be missing then, and the simulator starts
 * with no account (an administrator adds them).
 */
function createAccounts({ dataDir, providers, clientsFile, now = Date.now, log = () => {} }) {
  try {
    fs.accessSync(dataDir, fs.constants.R_OK | fs.constants.W_OK);
  } catch (error) {
    throw new ConfigError(error.code === 'ENOENT'
      ? `the data folder does not exist (${dataDir})`
      : `the data folder cannot be written by this user (${dataDir}): ${error.code}`);
  }
  const file = path.join(dataDir, ACCOUNTS_FILE);
  const auditFile = path.join(dataDir, AUDIT_FILE);
  // Per provider: client_id → { digest, createdAt }.
  let accounts;
  let imported = null;
  if (fs.existsSync(file)) {
    accounts = readAccountsFile(file, providers);
  } else if (clientsFile && fs.existsSync(clientsFile)) {
    accounts = importClientsFile(clientsFile, providers, now());
    imported = [...accounts.values()].reduce((n, byId) => n + byId.size, 0);
  } else {
    accounts = new Map();
  }
  // Since the start: when each account last received a token. Not stored, so
  // that a token request costs no write.
  const lastToken = new Map();

  // What the token endpoint and the Bearer check read (config.js): provider →
  // client_id → digest. Kept in step with `accounts`, the same Map object for
  // the life of the process.
  const clients = new Map();
  // #1624: the subscription keys the Bearer check reads (config.js
  // subscriptionKeyMatches()): provider → client_id → digest, of the accounts
  // that hold one. Kept in step the same way.
  const subscriptionKeys = new Map();
  // #1624 part B: the accounts that send their key alone: provider → Set.
  const keyOnly = new Map();
  function syncClients(key) {
    const byId = accounts.get(key);
    const keyed = [...(byId || new Map())].filter(([, a]) => a.keyDigest);
    if (keyed.length > 0) subscriptionKeys.set(key, new Map(keyed.map(([id, a]) => [id, a.keyDigest])));
    else subscriptionKeys.delete(key);
    const alone = keyed.filter(([, a]) => a.keyOnly).map(([id]) => id);
    if (alone.length > 0) keyOnly.set(key, new Set(alone));
    else keyOnly.delete(key);
    if (!byId || byId.size === 0) {
      clients.delete(key);
      return;
    }
    clients.set(key, new Map([...byId].map(([id, a]) => [id, a.digest])));
  }

  // A change is written first, then applied: a write that fails changes nothing.
  function commit(key, byId) {
    const next = new Map(accounts);
    next.set(key, byId);
    writeAtomically(file, serialise(next));
    accounts = next;
    syncClients(key);
  }

  // #1683: each line tied to the one before it.
  const journal = createJournal({ file: auditFile, headFile: path.join(dataDir, AUDIT_HEAD_FILE), write: writeAtomically, now, log });

  function audit(entry) {
    try {
      journal.append(entry);
    } catch (error) {
      // The change is made; the audit line is lost, and the log says so.
      log({ auditError: error.code || error.message });
    }
  }

  // The state of an account as it is kept now, for the line of its change.
  const stateNow = (key, clientId) => stateOf(accounts.get(key).get(clientId));

  function providerOf(key) {
    if (typeof key !== 'string' || !providers.has(key)) throw new AccountError(404, 'UNKNOWN_PROVIDER', 'No such provider.');
    return accounts.get(key) || new Map();
  }

  function accountOf(key, clientId) {
    const byId = providerOf(key);
    if (typeof clientId !== 'string' || !byId.has(clientId)) throw new AccountError(404, 'UNKNOWN_ACCOUNT', 'No such account.');
    return byId;
  }

  /** Every provider with its accounts, sorted by client id. No secret, no digest. */
  function list() {
    return [...providers.values()].map((p) => ({
      provider: p.key,
      name: p.name,
      osdmVersion: p.osdmVersion,
      accounts: [...(accounts.get(p.key) || new Map())]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([clientId, a]) => ({
          clientId,
          createdAt: new Date(a.createdAt).toISOString(),
          lastTokenAt: lastToken.has(`${p.key}\n${clientId}`) ? new Date(lastToken.get(`${p.key}\n${clientId}`)).toISOString() : null,
          subscriptionKey: keyStateOf(a),
        })),
    }));
  }

  /**
   * A new account: the id given, or the next free one of its kind. Returns its
   * id and its secret, the only time the secret is seen.
   */
  function add(key, { clientId, kind } = {}, by = 'system') {
    const byId = providerOf(key);
    if (byId.size >= MAX_ACCOUNTS_PER_PROVIDER) throw new AccountError(409, 'TOO_MANY_ACCOUNTS', `A provider holds at most ${MAX_ACCOUNTS_PER_PROVIDER} accounts.`);
    let id = clientId;
    if (id === undefined || id === '') {
      const k = kind === undefined ? 'tst' : kind;
      if (!KINDS.has(k)) throw new AccountError(400, 'INVALID_KIND', 'The kind of account is "tst" or "tstmgr".');
      id = nextId(key, k, byId);
    } else if (typeof id !== 'string' || !CLIENT_ID.test(id) || id in Object.prototype) {
      // #1464: nor a name every JavaScript object has a member of ("constructor", "__proto__").
      throw new AccountError(400, 'INVALID_CLIENT_ID', 'A client id is 3 to 64 printable characters, without a colon or a space, and not a reserved name.');
    } else if (byId.has(id)) {
      throw new AccountError(409, 'ACCOUNT_EXISTS', 'This provider already has an account with this id.');
    }
    const secret = newSecret();
    const at = now();
    const next = new Map(byId);
    next.set(id, { digest: digest(secret), createdAt: at });
    commit(key, next);
    audit({ by, action: 'account_added', provider: key, clientId: id, state: stateNow(key, id) });
    return { provider: key, clientId: id, clientSecret: secret };
  }

  /** Delete an account: its tokens are refused from now on, even if the id comes back. */
  function remove(key, clientId, by = 'system') {
    const next = new Map(accountOf(key, clientId));
    next.delete(clientId);
    commit(key, next);
    lastToken.delete(`${key}\n${clientId}`);
    audit({ by, action: 'account_deleted', provider: key, clientId });
  }

  /** A new secret: the old one and every token issued before stop working. */
  function resetSecret(key, clientId, by = 'system') {
    const byId = accountOf(key, clientId);
    const secret = newSecret();
    const next = new Map(byId);
    next.set(clientId, { ...byId.get(clientId), digest: digest(secret) });
    commit(key, next);
    audit({ by, action: 'secret_reset', provider: key, clientId, state: stateNow(key, clientId) });
    return { provider: key, clientId, clientSecret: secret };
  }

  /**
   * #1631: a new subscription key for an account, sent beside its token, or
   * alone (`alone`, the company's *Subscription key only* mode in OSCAR). The
   * key replaces any earlier one, which stops working at once; it is kept as
   * its SHA-256 and returned this once.
   */
  function setSubscriptionKey(key, clientId, { alone = false } = {}, by = 'system') {
    if (typeof alone !== 'boolean') throw new AccountError(400, 'INVALID_ALONE', '"alone" is true or false.');
    const byId = accountOf(key, clientId);
    const subscriptionKey = newSecret();
    const next = new Map(byId);
    const { keyOnly: _was, ...account } = byId.get(clientId);
    next.set(clientId, { ...account, keyDigest: digest(subscriptionKey), ...(alone ? { keyOnly: true } : {}) });
    commit(key, next);
    audit({ by, action: 'subscription_key_set', provider: key, clientId, alone, state: stateNow(key, clientId) });
    return { provider: key, clientId, subscriptionKey, alone };
  }

  /** #1631: the account sends no key any more: its token alone, as before #1624. */
  function removeSubscriptionKey(key, clientId, by = 'system') {
    const byId = accountOf(key, clientId);
    const { keyDigest: _key, keyOnly: _alone, ...account } = byId.get(clientId);
    const next = new Map(byId);
    next.set(clientId, account);
    commit(key, next);
    audit({ by, action: 'subscription_key_removed', provider: key, clientId, state: stateNow(key, clientId) });
    return { provider: key, clientId, subscriptionKey: 'none' };
  }

  /**
   * The tag a token carries of the secret it was asked with: 16 hex
   * characters of the secret's digest, which tell secrets apart and say
   * nothing usable about them.
   */
  function secretTag(key, clientId) {
    const account = accounts.get(key)?.get(clientId);
    return account ? account.digest.toString('hex').slice(0, 16) : '';
  }

  /** Was a token with this tag asked with the account's current secret? */
  function tokenAccepted(key, clientId, tag) {
    const current = secretTag(key, clientId);
    return current !== '' && typeof tag === 'string' && tag === current;
  }

  function noteToken(key, clientId) {
    lastToken.set(`${key}\n${clientId}`, now());
  }

  /** The last `limit` audit lines, newest first. */
  function auditTail(limit = 200) {
    let text;
    try {
      const fd = fs.openSync(auditFile, 'r');
      try {
        const { size } = fs.fstatSync(fd);
        const length = Math.min(size, AUDIT_TAIL_BYTES);
        const buffer = Buffer.alloc(length);
        fs.readSync(fd, buffer, 0, length, size - length);
        text = buffer.toString('utf8');
        // A tail that starts inside a line drops that line.
        if (length < size) text = text.slice(text.indexOf('\n') + 1);
      } finally {
        fs.closeSync(fd);
      }
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    const entries = [];
    for (const line of text.split('\n').reverse()) {
      if (entries.length >= limit) break;
      if (!line) continue;
      try {
        // #1683: what ties the lines and says the accounts' states is for the check, not for who reads the journal.
        const { tie: _tie, state: _state, states: _states, ...entry } = JSON.parse(line);
        entries.push(entry);
      } catch { /* a line cut by a crash is left out */ }
    }
    return entries;
  }

  // #1683: the journal and the accounts file as they are now.
  let lastCheck = null;

  // The accounts file as a start would read it; null when it does not read.
  function statesInFile() {
    try {
      return fs.existsSync(file) ? statesOf(readAccountsFile(file, providers)) : {};
    } catch {
      return null;
    }
  }

  /**
   * Checks the journal, and compares the accounts file with it. The answer
   * names providers and accounts, never a secret, a digest or a state.
   */
  function check() {
    const left = journalStates();
    const { listed, ...journalState } = journal.check({ onEntry: left.take });
    const states = statesInFile();
    const differences = states === null ? [] : differencesOf(states, left.states());
    const counts = { no_line: 0, changed: 0, missing: 0 };
    for (const d of differences) counts[d.kind] += 1;
    lastCheck = {
      checkedAt: new Date(journalState.checkedAt).toISOString(),
      journal: { state: journalState.state, lines: journalState.lines, before: journalState.before, tied: journalState.tied, breaks: journalState.breaks, first: journalState.first, listed },
      accounts: {
        readable: states !== null,
        compared: states === null ? 0 : Object.keys(states).length,
        counts,
        differences: differences.slice(0, MAX_DIFFERENCES_LISTED),
      },
    };
    return lastCheck;
  }

  const count = () => [...accounts.values()].reduce((n, byId) => n + byId.size, 0);
  for (const key of accounts.keys()) syncClients(key);
  if (imported !== null) {
    writeAtomically(file, serialise(accounts));
    audit({ by: 'system', action: 'imported_clients_file', count: imported, states: statesOf(accounts) });
  } else if (!journal.started() && count() > 0) {
    // #1683: a data folder of before, whose journal ties nothing yet. The
    // accounts are written down as they are found, once: from here on a
    // change outside the simulator shows.
    audit({ by: 'system', action: 'accounts_recorded', count: count(), states: statesOf(accounts) });
  }
  check();

  return {
    clients, subscriptionKeys, keyOnly, list, add, remove, resetSecret, setSubscriptionKey, removeSubscriptionKey, secretTag, tokenAccepted, noteToken, auditTail, count, imported, audit,
    check, lastCheck: () => lastCheck,
  };
}

module.exports = {
  createAccounts, AccountError, writeAtomically, stateOf, statesInJournal, differencesOf,
  MAX_ACCOUNTS_PER_PROVIDER, MAX_DIFFERENCES_LISTED, ACCOUNTS_FILE, AUDIT_FILE, AUDIT_HEAD_FILE,
};
