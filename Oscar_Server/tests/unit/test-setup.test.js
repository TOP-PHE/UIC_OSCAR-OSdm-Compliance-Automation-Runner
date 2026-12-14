// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * test-setup.test.js — what tests/setup.js makes on the disk before a test file.
 *
 * A test file passes alone, as the first Jest run of a fresh copy. Four tests
 * of server.test.js did not (seen 2026-12-14): they ask GET /health, whose
 * write test needs the server's data folder, and under test nothing made that
 * folder before a test stored a file in it. The set-up makes it now.
 *
 * No other test can show that it does: in a full run, and in any copy where
 * the tests have run once, the folder is there already. So the set-up is run
 * here by itself, as a process, in a folder that holds nothing else.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SETUP = path.resolve(__dirname, '..', 'setup.js');

describe('the set-up of a test file and the server\'s data folder', () => {
  let root;
  let dataDir;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-setup-'));
    dataDir = path.join(root, 'data');
    fs.mkdirSync(path.join(root, 'tests'));
  });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  // The set-up finds the server's folder from its own place: a copy of it in
  // <root>/tests/ takes <root> for the server's folder.
  function runSetUp() {
    const copy = path.join(root, 'tests', 'setup.js');
    fs.copyFileSync(SETUP, copy);
    return spawnSync(process.execPath, [copy], { encoding: 'utf8', timeout: 30000 });
  }

  test('where there is none, it is made, and nothing is written in it', () => {
    const done = runSetUp();
    expect([done.status, done.stderr]).toEqual([0, '']);
    expect(fs.statSync(dataDir).isDirectory()).toBe(true);
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  test('one that is there is left as it is', () => {
    fs.mkdirSync(path.join(dataDir, 'datafiles'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'datafiles', 'kept.json'), '{}');
    const done = runSetUp();
    expect([done.status, done.stderr]).toEqual([0, '']);
    expect(fs.readdirSync(dataDir)).toEqual(['datafiles']);
    expect(fs.readFileSync(path.join(dataDir, 'datafiles', 'kept.json'), 'utf8')).toBe('{}');
  });

  // A file is in the folder's place: the folder cannot be made, on any system.
  test('one that cannot be made stops the set-up, which names it', () => {
    fs.writeFileSync(dataDir, 'not a folder');
    const done = runSetUp();
    expect(done.status).not.toBe(0);
    expect(done.stderr).toContain('EEXIST');
    expect(done.stderr).toContain(dataDir);
    expect(fs.readFileSync(dataDir, 'utf8')).toBe('not a folder');
  });
});
