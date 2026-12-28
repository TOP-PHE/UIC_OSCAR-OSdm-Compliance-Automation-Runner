// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * installedComponents.js — what this server runs on and the open-source
 * components it carries (#1757), for the administrators' Server Config page.
 *
 * Everything is read from what is installed, never from what a file of the
 * repository asks for:
 *   - npm keeps beside the packages the list of what it installed, with each
 *     one's version and licence (node_modules/.package-lock.json): the
 *     server's, and Bruno's in its own folder;
 *   - Node says what it carries (process.versions);
 *   - the script vendored for the pages has a notice (public/vendor);
 *   - the image's system keeps its own list (dpkg's status file) and its
 *     name (/etc/os-release).
 *
 * A name, a version and a licence are text written by others: each is kept
 * short and plain here, and a page draws it as text. No path of the server
 * leaves this module, and none comes from a request.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_COMPONENTS = 5000;
const MAX_NAME = 214;        // npm's own limit for a package's name
const MAX_VERSION = 64;
const MAX_LICENCE = 120;
const MAX_CELL = 400;         // a cell of a notice's table
const MAX_UP = 8;            // folders walked up from the Bruno command
const MAX_OWN_WORD = 200;    // packages asked for their own word on their licence
// A place in npm's list: node_modules/<name>, nested or not, and nothing that climbs.
const LOCK_PLACE = /^node_modules\/(@[\w.-]+\/)?[\w.-]+(\/node_modules\/(@[\w.-]+\/)?[\w.-]+)*$/;

const OS_RELEASE = '/etc/os-release';
const DPKG_STATUS = '/var/lib/dpkg/status';

/** Why a list could not be read: words of a fixed list, never an error's own text. */
const UNREAD = { ENOENT: 'not_found', ENOTDIR: 'not_found', TOO_LARGE: 'too_large', NOT_JSON: 'not_readable', NOT_A_FILE: 'not_readable' };

/** One line of plain text, cut at `max`: no control character, no line break. */
function plain(value, max) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  // Cc: the control characters; Zl and Zp: the two Unicode line breaks.
  return String(value).replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').trim().slice(0, max);
}

/** A licence as a package writes it: a text, an object naming its type, or a list of either. */
function licenceText(value) {
  if (Array.isArray(value)) return plain(value.map(licenceText).filter(Boolean).join(', '), MAX_LICENCE);
  if (value && typeof value === 'object') return licenceText(value.type);
  return plain(value, MAX_LICENCE);
}

/** `node_modules/a/node_modules/@scope/b` is the package `@scope/b`. */
function nameOfLockPath(key) {
  const marker = 'node_modules/';
  const at = key.lastIndexOf(marker);
  return plain(at < 0 ? key : key.slice(at + marker.length), MAX_NAME);
}

function byNameThenVersion(a, b) {
  return a.name.localeCompare(b.name, 'en') || a.version.localeCompare(b.version, 'en', { numeric: true });
}

/**
 * The packages npm installed, from its own list, each with its place in it.
 * A package installed twice at one version is one line; one that only
 * development needs is left out (the image installs none of those).
 */
function lockRows(lock) {
  const packages = lock && typeof lock === 'object' && lock.packages && typeof lock.packages === 'object' ? lock.packages : {};
  const seen = new Map();
  for (const [key, entry] of Object.entries(packages)) {
    if (key === '' || !entry || typeof entry !== 'object' || entry.dev === true || entry.link === true) continue;
    const name = nameOfLockPath(key);
    const version = plain(entry.version, MAX_VERSION);
    if (name === '' || version === '') continue;
    const id = `${name}\n${version}`;
    if (!seen.has(id)) seen.set(id, { name, version, licence: licenceText(entry.license), at: key });
    if (seen.size >= MAX_COMPONENTS) break;
  }
  return [...seen.values()].sort(byNameThenVersion);
}

/** The same, as the list answers it: a name, a version, a licence. */
function componentsOfLock(lock) {
  return lockRows(lock).map(({ name, version, licence }) => ({ name, version, licence }));
}

/** What Node carries, Node itself first. */
function runtimeParts(versions = process.versions) {
  const rows = [];
  for (const [key, value] of Object.entries(versions || {})) {
    const version = plain(value, MAX_VERSION);
    if (version !== '') rows.push({ name: key === 'node' ? 'Node.js' : plain(key, MAX_NAME), version, licence: '' });
  }
  return rows.sort((a, b) => (b.name === 'Node.js') - (a.name === 'Node.js') || byNameThenVersion(a, b));
}

/** The packages the image's system has installed, from dpkg's status file. */
function systemPackages(statusText) {
  const rows = [];
  let fields = new Map();
  // A paragraph is one package: its fields, then an empty line.
  const endOfPackage = () => {
    // "install ok installed": the third word is the state (not "half-installed", not "config-files").
    const installed = String(fields.get('Status') || '').split(/\s+/)[2] === 'installed';
    const name = plain(fields.get('Package'), MAX_NAME);
    const version = plain(fields.get('Version'), MAX_VERSION);
    if (installed && name !== '' && version !== '' && rows.length < MAX_COMPONENTS) rows.push({ name, version, licence: '' });
    fields = new Map();
  };
  for (const line of String(statusText || '').split('\n')) {
    if (rows.length >= MAX_COMPONENTS) break;
    if (line.trim() === '') {
      if (fields.size > 0) endOfPackage();
      continue;
    }
    const colon = line.indexOf(':');
    // A line that goes on with the field before it starts with a space: read
    // with that space, its name is no field asked for. The first line of a name wins.
    const name = colon > 0 ? line.slice(0, colon) : '';
    if (name !== '' && !fields.has(name)) fields.set(name, line.slice(colon + 1).trim());
  }
  endOfPackage();
  return rows.sort(byNameThenVersion);
}

/** The system's own name, from /etc/os-release (`PRETTY_NAME="…"`). */
function osReleaseName(text) {
  const found = /^PRETTY_NAME=(.*)$/m.exec(String(text || ''));
  return found ? plain(found[1].trim().replace(/^(["'])(.*)\1$/, '$2'), 80) : '';
}

/** A cell's text without its Markdown: a link is its words, and the marks of code and bold go. */
function bareCell(text) {
  let rest = String(text ?? '').slice(0, MAX_CELL);
  let out = '';
  let close = rest.indexOf('](');
  while (close !== -1) {
    const end = rest.indexOf(')', close);
    if (end === -1) break;
    const open = rest.lastIndexOf('[', close);
    out += open === -1 ? rest.slice(0, end + 1) : rest.slice(0, open) + rest.slice(open + 1, close);
    rest = rest.slice(end + 1);
    close = rest.indexOf('](');
  }
  return (out + rest).replaceAll('`', '').replaceAll('*', '').trim();
}

/** The rows of a notice's table, by the words of their first cell: `| Version | **3.12.0** |`. */
function noticeCells(noticeText) {
  const cells = new Map();
  for (const line of String(noticeText || '').split('\n')) {
    // "| label | value |": nothing before the first bar, the label, the value.
    const parts = line.trim().split('|');
    if (parts.length < 4 || parts[0] !== '') continue;
    const label = parts[1].trim().toLowerCase();
    if (label !== '' && !cells.has(label)) cells.set(label, parts[2]);
  }
  return cells;
}

/** What a vendored script's notice says of it: its package, version and licence. */
function vendoredPart(noticeText, folder) {
  const cells = noticeCells(noticeText);
  const version = plain(bareCell(cells.get('version')), MAX_VERSION);
  if (version === '') return null;
  return {
    name: plain(bareCell(cells.get('package')), MAX_NAME) || plain(folder, MAX_NAME),
    version,
    licence: plain(bareCell(cells.get('license')), MAX_LICENCE),
  };
}

/** How many components each licence covers, the most common first. */
function licenceCounts(components) {
  const counts = new Map();
  for (const component of components) {
    const licence = component.licence || '';
    counts.set(licence, (counts.get(licence) || 0) + 1);
  }
  return [...counts.entries()].map(([licence, count]) => ({ licence, count }))
    .sort((a, b) => b.count - a.count || a.licence.localeCompare(b.licence, 'en'));
}

function group(key, title, components, unread) {
  const out = { key, title, count: components.length, licences: licenceCounts(components), components };
  if (unread) out.unread = unread;
  return out;
}

// ── Reading ─────────────────────────────────────────────────────────────────

/**
 * A file's text, or the word that says why it was not read. The file is
 * opened once: its size is checked and its text read on that opening, so
 * what is read is what was checked, whatever its name leads to afterwards.
 */
async function textOf(file, io) {
  let opened;
  try {
    opened = await io.open(file, 'r');
    const stat = await opened.stat();
    if (!stat.isFile()) return { unread: UNREAD.NOT_A_FILE };
    if (stat.size > MAX_FILE_BYTES) return { unread: UNREAD.TOO_LARGE };
    const text = await opened.readFile('utf8');
    // A file that grew while it was read is refused as one too large.
    return text.length > MAX_FILE_BYTES ? { unread: UNREAD.TOO_LARGE } : { text };
  } catch (err) {
    return { unread: UNREAD[err?.code] || 'not_readable' };
  } finally {
    await opened?.close().catch(() => { /* closed already: nothing is left open */ });
  }
}

/**
 * A package's own word on its licence. npm's list keeps the `license` of a
 * package and nothing else: a package that states it in the form of before
 * (`licenses`, a list) has none there.
 */
async function ownLicence(folder, at, io) {
  if (!LOCK_PLACE.test(at) || at.split('/').some((part) => part === '.' || part === '..')) return '';
  const read = await textOf(path.join(folder, ...at.split('/'), 'package.json'), io);
  if (read.unread) return '';
  try {
    const own = JSON.parse(read.text);
    return licenceText(own?.license) || licenceText(own?.licenses);
  } catch {
    return '';
  }
}

async function lockOf(folder, io) {
  const read = await textOf(path.join(folder, 'node_modules', '.package-lock.json'), io);
  if (read.unread) return read;
  let rows;
  try {
    rows = lockRows(JSON.parse(read.text));
  } catch {
    return { unread: UNREAD.NOT_JSON };
  }
  const unstated = rows.filter((row) => row.licence === '').slice(0, MAX_OWN_WORD);
  const own = await Promise.all(unstated.map((row) => ownLicence(folder, row.at, io)));
  unstated.forEach((row, i) => { row.licence = own[i]; });
  return { components: rows.map(({ name, version, licence }) => ({ name, version, licence })) };
}

/**
 * The folder Bruno is installed in, found from the command the runs start:
 * the command's real file, then the first folder above it that holds npm's
 * list and Bruno's own package. null when the command is a bare name or
 * leads nowhere (a development machine whose command is a stand-in).
 */
function brunoFolder(bruCmd, io = fs) {
  if (typeof bruCmd !== 'string' || !path.isAbsolute(bruCmd)) return null;
  let at;
  try {
    at = path.dirname(io.realpathSync(bruCmd));
  } catch {
    return null;
  }
  for (let up = 0; up < MAX_UP; up += 1) {
    if (io.existsSync(path.join(at, 'node_modules', '@usebruno', 'cli', 'package.json'))) return at;
    const parent = path.dirname(at);
    if (parent === at) return null;
    at = parent;
  }
  return null;
}

/** The version of the Bruno CLI the runs start, or null. */
function brunoVersion(bruCmd, io = fs) {
  const folder = brunoFolder(bruCmd, io);
  if (!folder) return null;
  try {
    const own = JSON.parse(io.readFileSync(path.join(folder, 'node_modules', '@usebruno', 'cli', 'package.json'), 'utf8'));
    return plain(own.version, MAX_VERSION) || null;
  } catch {
    return null;
  }
}

/** The system this process runs on: in a container, the image's, not the machine's. */
function systemOf(io = fs, host = os) {
  let name = '';
  try {
    name = osReleaseName(io.readFileSync(OS_RELEASE, 'utf8'));
  } catch {
    name = '';
  }
  return {
    name: name || plain(host.type(), 80),
    kernel: plain(host.release(), 80),
    arch: plain(host.arch(), 20),
  };
}

async function vendoredParts(publicDir, io) {
  const root = path.join(publicDir, 'vendor');
  let folders;
  try {
    folders = (await io.readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
  const parts = [];
  for (const folder of folders.sort((a, b) => a.localeCompare(b, 'en')).slice(0, 50)) {
    const read = await textOf(path.join(root, folder, 'NOTICE.md'), io);
    const part = read.text ? vendoredPart(read.text, folder) : null;
    if (part) parts.push(part);
  }
  return parts;
}

/**
 * Every group, read now. `places` and `io` are the tests' way in; the server
 * calls `installed()`.
 */
async function readInstalled(places, io = fs.promises, syncIo = fs) {
  const server = await lockOf(places.appDir, io);
  const brunoDir = brunoFolder(places.bruCmd, syncIo);
  const bruno = brunoDir ? await lockOf(brunoDir, io) : { unread: 'not_found' };
  const brunoIs = brunoVersion(places.bruCmd, syncIo);
  const system = await textOf(places.dpkgStatus, io);
  const systemName = systemOf(syncIo).name;
  const runtime = runtimeParts(places.versions);
  const groups = [
    group('server', 'OSCAR server: npm packages', server.components || [], server.unread),
    group('bruno', brunoIs ? `Bruno CLI ${brunoIs}: npm packages` : 'Bruno CLI: npm packages', bruno.components || [], bruno.unread),
    group('runtime', 'Node.js and what it carries', runtime),
    group('pages', 'Pages: vendored script', await vendoredParts(places.publicDir, io)),
    group('system', systemName ? `System packages of the image (${systemName})` : 'System packages of the image',
      system.text ? systemPackages(system.text) : [], system.unread),
  ];
  return { total: groups.reduce((sum, g) => sum + g.count, 0), groups };
}

/**
 * The list as the sheets of a workbook (utils/xlsxWorkbook.js): every
 * component with its group, then the licences counted by group.
 */
function sheetsOf(list) {
  const groups = list && Array.isArray(list.groups) ? list.groups : [];
  return [
    {
      name: 'Components',
      columns: [{ title: 'Group', width: 44 }, { title: 'Name', width: 44 }, { title: 'Version', width: 22 }, { title: 'Licence', width: 30 }],
      rows: groups.flatMap((g) => g.components.map((c) => [g.title, c.name, c.version, c.licence || 'not stated'])),
    },
    {
      name: 'Licences',
      columns: [{ title: 'Group', width: 44 }, { title: 'Licence', width: 30 }, { title: 'Components', width: 14 }],
      rows: groups.flatMap((g) => g.licences.map((l) => [g.title, l.licence || 'not stated', l.count])),
    },
  ];
}

let kept = null;

/**
 * What is installed, read once for the life of the process: none of it moves
 * while the server runs (a new image is a new process).
 */
function installed() {
  kept = kept || readInstalled({
    appDir: path.resolve(__dirname, '../..'),
    publicDir: path.resolve(__dirname, '../../public'),
    bruCmd: process.env.BRU_CMD || '',
    dpkgStatus: DPKG_STATUS,
    versions: process.versions,
  });
  return kept;
}

/** Tests only: read again at the next call. */
function _forget() {
  kept = null;
}

module.exports = {
  installed, readInstalled, componentsOfLock, runtimeParts, systemPackages, osReleaseName, vendoredPart,
  licenceCounts, licenceText, nameOfLockPath, brunoFolder, brunoVersion, systemOf, plain, sheetsOf, _forget,
  MAX_FILE_BYTES, MAX_COMPONENTS,
};
