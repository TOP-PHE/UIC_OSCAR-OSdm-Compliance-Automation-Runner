// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * shell-own-variables.test.js — #1680: no shell script of the repository
 * keeps something of its own in a variable bash writes by itself.
 *
 * bash gives some variables a value whatever the script does: LINES and
 * COLUMNS take the window's size after each command it starts when its error
 * output is a terminal, SECONDS counts, RANDOM is drawn at each read. A
 * script that names one of its own variables so loses its value at a moment
 * it does not choose. The daily check of a Docker host kept the names of its
 * lines in LINES: started by systemd, and by every test, it worked; started
 * by hand from a terminal it ended on "unbound variable" and wrote no result.
 *
 * What is read: every *.sh of the repository, and the scripts of the
 * workflows (their run: blocks are bash).
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');

// Variables bash writes by itself while a script runs, or refuses to have
// written (the read-only ones). From bash's manual, "Bash Variables".
const BASH_WRITES = Object.freeze([
  'LINES', 'COLUMNS',
  'SECONDS', 'RANDOM', 'SRANDOM', 'EPOCHSECONDS', 'EPOCHREALTIME',
  'LINENO', 'FUNCNAME', 'PIPESTATUS', 'GROUPS', 'DIRSTACK', 'BASHPID',
  'BASH_COMMAND', 'BASH_SUBSHELL', 'BASH_LINENO', 'BASH_SOURCE', 'BASH_REMATCH', 'BASH_ARGC', 'BASH_ARGV',
  'UID', 'EUID', 'PPID', 'BASHOPTS', 'SHELLOPTS',
]);
const NAMES = BASH_WRITES.join('|');

// The ways a script gives a variable a value, or makes it its own.
const WAYS = Object.freeze([
  // NAME=..., NAME+=..., NAME[i]=..., with or without local / declare / export / readonly before it
  new RegExp(String.raw`(?:^|[;&|(){}\s])(?:(?:local|declare|typeset|export|readonly)\s+(?:-[A-Za-z]+\s+)*)?(${NAMES})(?:\[[^\]]*\])?\+?=`),
  // local NAME, declare -a NAME, readonly a NAME
  new RegExp(String.raw`(?:^|[;&|(){}\s])(?:local|declare|typeset|readonly)\s+(?:-[A-Za-z]+\s+)*(?:[A-Za-z_][A-Za-z0-9_]*(?:=\S*)?\s+)*(${NAMES})(?![A-Za-z0-9_])`),
  // for NAME in ..., for ((NAME=...
  new RegExp(String.raw`(?:^|[;&|(){}\s])for\s+(?:\(\(\s*)?(${NAMES})(?![A-Za-z0-9_])`),
  // read -r a NAME, mapfile -t NAME, readarray NAME
  new RegExp(String.raw`(?:^|[;&|(){}\s])(?:read|mapfile|readarray)(?:\s+[^\s;|&]+)*\s+(${NAMES})(?![A-Za-z0-9_])`),
  // printf -v NAME, getopts "ab:" NAME
  new RegExp(String.raw`(?:^|[;&|(){}\s])printf\s+-v\s+(${NAMES})(?![A-Za-z0-9_])`),
  new RegExp(String.raw`(?:^|[;&|(){}\s])getopts\s+\S+\s+(${NAMES})(?![A-Za-z0-9_])`),
]);

/** The variable of bash's a line makes its own, or null. Comment lines say nothing. */
function ownedIn(line) {
  if (/^\s*#/.test(line)) return null;
  for (const way of WAYS) {
    const found = way.exec(line);
    if (found) return found[1];
  }
  return null;
}

/** Every place of a text that does so: [{ line, name }]. */
function findingsIn(text) {
  const found = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const name = ownedIn(line);
    if (name) found.push({ line: index + 1, name });
  });
  return found;
}

const LEFT_OUT = new Set(['.git', 'node_modules', '.claude', 'coverage']);
function filesUnder(folder, keep, found = []) {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    if (LEFT_OUT.has(entry.name)) continue;
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) filesUnder(full, keep, found);
    else if (entry.isFile() && keep(entry.name)) found.push(full);
  }
  return found;
}
const nameOf = (file) => path.relative(REPO_ROOT, file).split(path.sep).join('/');

describe('what the test reads as a variable made the script\'s own', () => {
  test.each([
    ['LINES="image checkout"', 'LINES'],
    ['  COLUMNS=120', 'COLUMNS'],
    ['COLUMNS+=1', 'COLUMNS'],
    ['GROUPS[0]=x', 'GROUPS'],
    ['local SECONDS=0', 'SECONDS'],
    ['export RANDOM=7', 'RANDOM'],
    ['declare -a PIPESTATUS=(0)', 'PIPESTATUS'],
    ['local a b LINES', 'LINES'],
    ['declare -A DIRSTACK', 'DIRSTACK'],
    ['if true; then LINES=3; fi', 'LINES'],
    ['a=1; UID=0', 'UID'],
    ['for LINES in a b; do', 'LINES'],
    ['for ((SECONDS=0; SECONDS<3; SECONDS++)); do', 'SECONDS'],
    ['while read -r COLUMNS; do', 'COLUMNS'],
    ['read -r a LINES', 'LINES'],
    ['mapfile -t LINES < file', 'LINES'],
    ['printf -v RANDOM \'%s\' x', 'RANDOM'],
    ['getopts "ab:" LINENO', 'LINENO'],
    ['COLUMNS=200 ps aux', 'COLUMNS'],
  ])('%s', (line, name) => {
    expect(ownedIn(line)).toBe(name);
  });

  test.each([
    'echo "$LINES"',
    'width=$COLUMNS',
    'x=${LINES:-24}',
    '# LINES="image checkout"',
    '   # COLUMNS=3',
    'CHECK_LINES="image checkout"',
    'LINES_READ=3',
    'MY_COLUMNS=3',
    'tput lines',
    'cmd --COLUMNS=3',
    'echo "LINES=3"',
    'started=$SECONDS',
    'id=$RANDOM',
    'echo "${FUNCNAME[0]}: ${BASH_SOURCE[0]}"',
    'status=${PIPESTATUS[0]}',
    '[ "$UID" = 0 ]',
    'for line in $CHECK_LINES; do',
    'read -r line',
    'local line count',
    'printf -v out \'%s\' "$LINES"',
  ])('not: %s', (line) => {
    expect(ownedIn(line)).toBeNull();
  });

  test('the list holds the two the window changes, and no name twice', () => {
    expect(BASH_WRITES).toEqual(expect.arrayContaining(['LINES', 'COLUMNS']));
    expect(new Set(BASH_WRITES).size).toBe(BASH_WRITES.length);
  });
});

describe('no script of the repository keeps something of its own in a variable bash writes by itself', () => {
  const scripts = filesUnder(REPO_ROOT, (name) => name.endsWith('.sh'));
  const workflows = filesUnder(path.join(REPO_ROOT, '.github', 'workflows'), (name) => /\.ya?ml$/.test(name));

  test('the scripts and the workflows are found', () => {
    const names = scripts.map(nameOf);
    expect(names).toEqual(expect.arrayContaining([
      'OSCAR_Deploy/scripts/oscar-host-check.sh',
      'OSCAR_Deploy/scripts/oscar-host-check-schedule.sh',
      'OSCAR_Deploy/scripts/refresh-collection.sh',
      'OSCAR_Deploy/scripts/oscar-backup.sh',
    ]));
    expect(scripts.length).toBeGreaterThanOrEqual(20);
    expect(workflows.length).toBeGreaterThanOrEqual(10);
  });

  test('none of the shell scripts does', () => {
    const found = scripts.flatMap((file) => findingsIn(fs.readFileSync(file, 'utf8')).map((f) => `${nameOf(file)}:${f.line}: ${f.name}`));
    expect(found).toEqual([]);
  });

  test('none of the workflows\' scripts does', () => {
    const found = workflows.flatMap((file) => findingsIn(fs.readFileSync(file, 'utf8')).map((f) => `${nameOf(file)}:${f.line}: ${f.name}`));
    expect(found).toEqual([]);
  });

  test('the daily check of a host names its lines CHECK_LINES, and reads LINES nowhere', () => {
    const text = fs.readFileSync(path.join(REPO_ROOT, 'OSCAR_Deploy', 'scripts', 'oscar-host-check.sh'), 'utf8');
    const code = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    expect(code).toMatch(/^CHECK_LINES="[a-z0-9 ]+"$/m);
    expect(code).not.toMatch(/(?<![A-Za-z_])LINES(?![A-Za-z_])/);
    expect(code).not.toMatch(/(?<![A-Za-z_])COLUMNS(?![A-Za-z_])/);
  });
});
