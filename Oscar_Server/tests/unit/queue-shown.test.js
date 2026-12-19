// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// What the Dashboard's and New Run's queue panels list (#1640): the runs going
// and the next queued, then one line for the others.

const fs = require('node:fs');
const path = require('node:path');
const Q = require('../../public/js/queue-shown.js');

const PUBLIC = path.join(__dirname, '../../public');
const read = (file) => fs.readFileSync(path.join(PUBLIC, file), 'utf8');

function queue(running, queued) {
  const runs = [];
  for (let i = 0; i < running; i++) runs.push({ id: `r${i}`, status: 'RUNNING' });
  for (let i = 0; i < queued; i++) runs.push({ id: `q${i}`, status: 'QUEUED' });
  return runs;
}

describe('queueShown()', () => {
  test('a batch of 220 runs: the 3 going, the next 10 queued, 207 left out', () => {
    const { shown, more } = Q.queueShown(queue(3, 217));
    expect(shown.map((r) => r.id)).toEqual(['r0', 'r1', 'r2', 'q0', 'q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9']);
    expect(more).toBe(207);
    expect(Q.moreText(more)).toBe('… and 207 more queued');
  });

  test('a short queue is listed whole, with no line under it', () => {
    const runs = queue(2, Q.MAX_QUEUED_SHOWN);
    expect(Q.queueShown(runs)).toEqual({ shown: runs, more: 0 });
    expect(Q.moreText(0)).toBe('');
  });

  test('every run going is listed, whatever their number', () => {
    const { shown, more } = Q.queueShown(queue(25, 1));
    expect(shown).toHaveLength(26);
    expect(more).toBe(0);
  });

  test('the queue order is kept, a run going after queued ones included', () => {
    const runs = [{ id: 'a', status: 'QUEUED' }, { id: 'b', status: 'RUNNING' }, { id: 'c', status: 'QUEUED' }];
    expect(Q.queueShown(runs, 1)).toEqual({ shown: [runs[0], runs[1]], more: 1 });
  });

  test('an answer without runs lists nothing', () => {
    expect(Q.queueShown(undefined)).toEqual({ shown: [], more: 0 });
    expect(Q.queueShown([null])).toEqual({ shown: [null], more: 0 });
    expect(Q.moreText('x')).toBe('');
  });
});

describe('the two pages', () => {
  test.each([['dashboard.html', 'dashboard.js'], ['run.html', 'run.js']])('%s loads the helper before %s', (page, script) => {
    const html = read(page);
    const helper = html.indexOf('<script src="/js/queue-shown.js"></script>');
    expect(helper).toBeGreaterThan(-1);
    expect(helper).toBeLessThan(html.indexOf(`<script src="/js/${script}"></script>`));
  });

  test.each(['js/dashboard.js', 'js/run.js'])('%s lists the queue through the helper and writes the line under it', (file) => {
    const src = read(file);
    expect(src).toContain('OscarQueueShown.queueShown(data.runs)');
    expect(src).toContain('esc(OscarQueueShown.moreText(');
    expect(src).not.toMatch(/data\.runs\.(map|forEach)\(/);
  });

  test("New Run reads the route's limit, which the route sends", () => {
    const src = read('js/run.js');
    expect(src).toContain('Number(data.concurrent_limit)');
    expect(src).not.toContain('data.slots_total');
    const route = fs.readFileSync(path.join(__dirname, '../../src/api/routes/runs.js'), 'utf8');
    expect(route).toContain('concurrent_limit: concurrentLimit,');
  });

  test("New Run's table wraps its long cells and keeps the status on one line", () => {
    const src = read('js/run.js');
    expect(src).toContain('font-size:13px;overflow-wrap:anywhere">');
    expect(src).toContain('<td style="padding:6px 8px;white-space:nowrap">\' + statusBadge');
    expect(src).toContain('font-weight:700;white-space:nowrap">\' + esc(pos)');
  });
});
