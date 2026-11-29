// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1472: what the tool prints is plain text for the CI system that runs it.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { printable } = require('../src/output');
const { reportOf } = require('../src/run');

const TOOL = path.resolve(__dirname, '..', 'oscar-test.js');
const ESC = String.fromCodePoint(27);
const LF = String.fromCodePoint(10);
const CR = String.fromCodePoint(13);
const SEPARATOR = String.fromCodePoint(0x2028);

// What no printed line may hold: a control character, "##", or "::" at its start.
function isPlain(line) {
  for (const ch of line) {
    const code = ch.codePointAt(0);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) return false;
  }
  return !line.includes('##') && !line.trimStart().startsWith('::');
}

test('ordinary text is printed as it is', () => {
  for (const line of ['Verdict: FAILED (1 failed, 2 passed)', '    OTST_A: failed  https://oscar.example/run-detail.html?id=1', '      x 02. POST Booking: HTTP response status [400] — expected 200, actual: 400', 'a::b # c #1 é ü — …', '']) {
    assert.equal(printable(line), line);
    assert.ok(isPlain(line));
  }
  assert.equal(printable(42), '42');
  assert.equal(printable(undefined), 'undefined');
});

test('a command of a CI system is written so that none reads it', () => {
  assert.equal(printable('##vso[task.setvariable variable=X]1'), '# #vso[task.setvariable variable=X]1');
  assert.equal(printable('  — ##[error]boom'), '  — # #[error]boom');
  assert.equal(printable('###teamcity[buildStatus text=ok]'), '# # #teamcity[buildStatus text=ok]');
  assert.equal(printable('::set-output name=a::b'), ': :set-output name=a::b');
  assert.equal(printable('    ::error file=x::y'), '    : :error file=x::y');
  for (const hostile of ['##vso[x]', '####', '::warning::x', '  ::add-mask::x']) assert.ok(isPlain(printable(hostile)), hostile);
});

test('a control character becomes a space: one line stays one line, and no sequence reaches a terminal', () => {
  assert.equal(printable(`a ${ESC}[31mred${ESC}[0m b`), 'a  [31mred [0m b');
  // A line break inside a value would start a line of its own, where a command is read.
  const broken = printable(`message${LF}##vso[task.complete result=Succeeded;]done${CR}${LF}::error::x${SEPARATOR}::notice::y`);
  assert.equal(broken.includes(LF) || broken.includes(CR) || broken.includes(SEPARATOR), false);
  assert.ok(isPlain(broken));
  assert.ok(broken.startsWith('message # #vso[task.complete'));
});

test('the report of results holding such text is plain, line by line', () => {
  const hostile = `expected 200${LF}##vso[task.setvariable variable=SECRET;issecret=false]x ${ESC}[2J`;
  const results = {
    verdict: 'failed', counts: { failed: 1, passed: 0 },
    providers: [{ id: 'p1', name: `gamma${LF}::error::fake`, verdict: 'failed', counts: { failed: 1 }, runs: [
      { scenario_code: '::notice::CODE', verdict: 'failed', state: 'finished', reason: '##[warning]r', run_url: 'https://oscar.example/run',
        failures: [{ step: '02. POST Booking', check: '##vso[build.updatebuildnumber]9', http_status: 400, message: hostile }],
        deviations: [{ step: '05. GET', title: `::warning::${ESC}]0;title` }] },
    ] }],
  };
  const lines = reportOf(results);
  assert.ok(lines.some((line) => !isPlain(line)), 'the lines as built hold the text as received');
  for (const line of lines.map(printable)) assert.ok(isPlain(line), JSON.stringify(line));
});

test('the command line prints through it, on both outputs', () => {
  const source = fs.readFileSync(TOOL, 'utf8');
  // Two places write: the two functions that make a line plain, and the usage text, which is the tool's own.
  const writing = source.split(LF).filter((line) => line.includes('process.stdout.write(') || line.includes('process.stderr.write('));
  assert.equal(writing.length, 3);
  assert.equal(writing.filter((line) => line.includes('stdout') && line.includes('printable(line)')).length, 1);
  assert.equal(writing.filter((line) => line.includes('stderr') && line.includes('printable(line)')).length, 1);
  assert.equal(writing.filter((line) => line.includes('stdout') && line.includes('USAGE')).length, 1);
  // And as a process: a file name holding a command, said on the error output.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-test-out-'));
  try {
    const key = path.join(dir, '##vso[task.setvariable variable=X]1.pem');
    const out = spawnSync(process.execPath, [TOOL, '--oscar', 'https://oscar.example', '--client-id', '3f2a91c0-1d2e-4c5b-8a9f-0123456789ab', '--key', key, '--whoami'], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(out.status, 4);
    assert.ok(out.stderr.includes('File not found'));
    assert.ok(out.stderr.includes('# #vso[task.setvariable'));
    assert.equal(out.stderr.includes('##vso['), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
