// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * server-mode.test.js — utils/serverMode.js: a developer's server is one
 * whose NODE_ENV says so, and the images say `production`. What a
 * developer's server alone does is developer-links.test.js.
 */

const fs = require('node:fs');
const path = require('node:path');
const M = require('../../src/utils/serverMode');

const REPO = path.join(__dirname, '..', '..', '..');

describe('a developer\'s server', () => {
  test('is one whose NODE_ENV says development, or test', () => {
    expect(M.DEVELOPER_MODES).toEqual(['development', 'test']);
    for (const mode of ['development', 'test']) expect(M.isDeveloperMode({ NODE_ENV: mode })).toBe(true);
  });

  test('is not one whose NODE_ENV is not set, or says anything else', () => {
    for (const mode of [undefined, '', 'production', 'staging', 'Development', 'TEST', 'dev', ' development']) {
      expect(M.isDeveloperMode({ NODE_ENV: mode })).toBe(false);
    }
    expect(M.isDeveloperMode({})).toBe(false);
  });

  test('reads the server\'s own environment when given none', () => {
    const saved = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'development';
      expect(M.isDeveloperMode()).toBe(true);
      delete process.env.NODE_ENV;
      expect(M.isDeveloperMode()).toBe(false);
    } finally {
      process.env.NODE_ENV = saved;
    }
  });
});

describe('the line at start', () => {
  test('none for a mode that is named', () => {
    for (const mode of ['production', 'development', 'test']) expect(M.startNotice({ NODE_ENV: mode })).toBeNull();
  });

  test('one for a mode that is not: it names both words', () => {
    for (const mode of [undefined, '', 'staging']) {
      const notice = M.startNotice({ NODE_ENV: mode });
      expect(notice).toContain('NODE_ENV=production');
      expect(notice).toContain('NODE_ENV=development');
    }
  });

  test('the server writes it', () => {
    const server = fs.readFileSync(path.join(REPO, 'Oscar_Server', 'src', 'server.js'), 'utf8');
    expect(server).toContain("const modeNotice = require('./utils/serverMode').startNotice();");
    expect(server).toContain('if (modeNotice) log.warn(modeNotice);');
  });
});

describe('the images', () => {
  // What a container reads when nothing sets NODE_ENV: the last ENV of the
  // image's last stage.
  function modeOf(file) {
    const lines = fs.readFileSync(path.join(REPO, file), 'utf8').split('\n').map((line) => line.trim());
    const lastStage = lines.slice(lines.findLastIndex((line) => line.startsWith('FROM ')));
    const set = lastStage.filter((line) => /^ENV\s/.test(line) && /\bNODE_ENV=/.test(line));
    return set.length ? set.at(-1).match(/\bNODE_ENV=(\S+)/)[1] : null;
  }

  test('each says production itself: the server\'s, the cluster\'s bundle and the run\'s', () => {
    for (const file of ['Oscar_Server/Dockerfile', 'OSCAR_Deploy/kubernetes/Dockerfile.bundle', 'OSCAR_Deploy/kubernetes/Dockerfile.run']) {
      expect([file, modeOf(file)]).toEqual([file, 'production']);
    }
  });

  test('the example of a local environment file leaves the mode to its reader, and names the developer\'s word', () => {
    const example = fs.readFileSync(path.join(REPO, 'Oscar_Server', '.env.example'), 'utf8');
    expect(example).toMatch(/^# NODE_ENV=development$/m);
    expect(example).not.toMatch(/^NODE_ENV=/m);
  });
});
