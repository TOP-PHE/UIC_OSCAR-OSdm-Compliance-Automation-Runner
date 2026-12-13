// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/** utils/byteBudget.js (#221): the bytes held in memory at one time. */

const { byteBudget } = require('../../src/utils/byteBudget');

// Whether a promise has resolved, after the turns it needs.
async function settled(promise) {
  let done = false;
  promise.then(() => { done = true; });
  await new Promise((resolve) => setImmediate(resolve));
  return done;
}

describe('a budget of bytes', () => {
  test('room is given at once while what is held stays within the budget, the budget itself included', async () => {
    const room = byteBudget(100);
    const a = await room.take(40);
    const b = await room.take(60);
    expect(room.held).toBe(100);
    expect(room.waiting).toBe(0);
    a(); b();
    expect(room.held).toBe(0);
  });

  test('past the budget a caller waits until enough is given back', async () => {
    const room = byteBudget(100);
    const a = await room.take(70);
    const second = room.take(31);
    expect(await settled(second)).toBe(false);
    expect(room.waiting).toBe(1);
    expect(room.held).toBe(70);
    a();
    const b = await second;
    expect(room.held).toBe(31);
    b();
    expect(room.held).toBe(0);
  });

  test('a caller alone is let in whatever it holds, and the next waits for it', async () => {
    const room = byteBudget(100);
    const big = await room.take(5000);
    expect(room.held).toBe(5000);
    const next = room.take(1);
    expect(await settled(next)).toBe(false);
    big();
    (await next)();
    expect(room.held).toBe(0);
  });

  test('callers are let in in the order they asked: a small one does not pass a large one that waits', async () => {
    const room = byteBudget(100);
    const first = await room.take(60);
    const order = [];
    const large = room.take(80).then((give) => { order.push('large'); return give; });
    const small = room.take(10).then((give) => { order.push('small'); return give; });
    // 60 + 10 would fit, but the large one asked before.
    expect(await settled(small)).toBe(false);
    first();
    const giveLarge = await large;
    const giveSmall = await small;
    expect(order).toEqual(['large', 'small']);
    expect(room.held).toBe(90);
    giveLarge(); giveSmall();
  });

  test('several that fit together are let in together when room comes', async () => {
    const room = byteBudget(100);
    const first = await room.take(100);
    const waiting = [room.take(30), room.take(30), room.take(30), room.take(30)];
    first();
    await new Promise((resolve) => setImmediate(resolve));
    expect(room.held).toBe(90);
    expect(room.waiting).toBe(1);
    const gives = await Promise.all(waiting.slice(0, 3));
    gives[0]();
    (await waiting[3])();
    gives[1](); gives[2]();
    expect(room.held).toBe(0);
  });

  test('giving back twice gives back once', async () => {
    const room = byteBudget(100);
    const a = await room.take(50);
    const b = await room.take(50);
    a(); a(); a();
    expect(room.held).toBe(50);
    b();
    expect(room.held).toBe(0);
  });

  test('what is not a number of bytes takes no room', async () => {
    const room = byteBudget(10);
    for (const bytes of [undefined, null, Number.NaN, -5, 'x']) (await room.take(bytes))();
    const a = await room.take(-5);
    expect(room.held).toBe(0);
    a();
    expect(room.held).toBe(0);
  });
});
