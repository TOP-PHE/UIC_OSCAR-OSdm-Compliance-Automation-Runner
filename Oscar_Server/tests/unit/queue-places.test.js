'use strict';

/**
 * queue-places.test.js — the place of each queued run in its queue (#221 review).
 *
 * The two routes that list a queue found each queued run's place by looking for
 * it in the list of the queued runs. `queuePlaces()` finds them in one pass;
 * the routes' own tests (`api-read-routes`, `runs-routes`, `tester-run-privacy`)
 * hold the answers.
 */

const { queuePlaces } = require('../../src/utils/queuePlaces');

const run = (id, status) => ({ id, status });

describe('the places of a queue', () => {
  test('a queued run has its place, counted from 1 in the order given', () => {
    const places = queuePlaces([run('a', 'QUEUED'), run('b', 'QUEUED'), run('c', 'QUEUED')]);
    expect([...places]).toEqual([['a', 1], ['b', 2], ['c', 3]]);
  });

  test('a run that is not queued has none, and takes none', () => {
    const places = queuePlaces([run('r1', 'RUNNING'), run('a', 'QUEUED'), run('r2', 'RUNNING'), run('b', 'QUEUED'), run('done', 'COMPLETED')]);
    expect([...places]).toEqual([['a', 1], ['b', 2]]);
    expect(places.get('r1')).toBeUndefined();
    expect(places.has('done')).toBe(false);
  });

  test('an empty list, and a list with nothing queued, give no place', () => {
    expect(queuePlaces([]).size).toBe(0);
    expect(queuePlaces([run('r', 'RUNNING')]).size).toBe(0);
  });

  test('the places are what looking for each run in the queued runs gave', () => {
    const statuses = ['QUEUED', 'RUNNING', 'QUEUED', 'QUEUED', 'RUNNING', 'QUEUED'];
    const runs = Array.from({ length: 600 }, (_, i) => run(`run-${i}`, statuses[i % statuses.length]));
    const queued = runs.filter((r) => r.status === 'QUEUED');
    const places = queuePlaces(runs);
    for (const r of runs) {
      expect(places.get(r.id) ?? null).toBe(r.status === 'QUEUED' ? queued.indexOf(r) + 1 : null);
    }
  });

  test('a long queue is placed in one pass: 200,000 queued runs well under a second', () => {
    // Looking for each run in the list of the queued runs took several seconds at this size.
    const runs = Array.from({ length: 200000 }, (_, i) => run(`run-${i}`, 'QUEUED'));
    const started = process.hrtime.bigint();
    const places = queuePlaces(runs);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    expect(places.size).toBe(200000);
    expect(places.get('run-199999')).toBe(200000);
    expect(ms).toBeLessThan(1000);
  });
});
