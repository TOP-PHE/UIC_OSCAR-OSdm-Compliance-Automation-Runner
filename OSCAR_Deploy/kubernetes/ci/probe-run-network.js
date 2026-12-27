// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// probe-run-network.js: what the pod of probe-run-network.sh runs. The
// script beside it gives this file to the pod's Node as text:
//
//   node -e "<this file>" probe <host> <port> <seconds>
//
// It tries <host>:<port> for <seconds>, a try every half second, and answers
// what the tries of the second half of that time say:
//
//   exit 0   open      every one of them connected
//   exit 10  closed    none of them did
//   exit 11  changing  some did and some did not
//
// Why the second half. A node takes a new pod's address into its rules a
// moment after the pod starts, and a try made in that moment says nothing
// of the rules (#1308). The answer wanted is the one that holds once the pod
// is in them, so the first half only gives the node the time. Every try is
// written on the pod's output, with its time from the start in
// milliseconds: the script prints them when they did not all agree.
//
// Any other exit is no answer (a Node that could not run this file ends 1):
// the script then says nothing of the port. Only `node:` modules: the file
// runs in the run image, where nothing else is promised.

const PAUSE_MS = 500;
const TRY_TIMEOUT_MS = 2000;
const EXIT = Object.freeze({ open: 0, closed: 10, changing: 11 });

/**
 * The answer of a list of tries ({ at, open }) made over `windowMs`: what
 * the tries begun in its second half say. No try there is `changing`: there
 * is nothing to answer from.
 */
function answerOf(tries, windowMs) {
  const late = tries.filter(one => one.at >= windowMs / 2);
  if (late.length === 0) return 'changing';
  if (late.every(one => one.open)) return 'open';
  if (late.every(one => !one.open)) return 'closed';
  return 'changing';
}

/** The tries on one line: `12:open 530:closed`. */
function lineOf(tries) {
  return tries.map(one => `${one.at}:${one.open ? 'open' : 'closed'}`).join(' ');
}

/**
 * Tries until `windowMs` have passed: a try begins while the time is not up,
 * and the last one is waited for. `connect()` resolves true when the port
 * answered; `now()` is a clock in milliseconds; `pause(ms)` resolves later.
 */
async function tryFor({ windowMs, connect, now, pause }) {
  const start = now();
  const tries = [];
  for (;;) {
    const at = now() - start;
    tries.push({ at, open: await connect() });
    if (now() - start + PAUSE_MS >= windowMs) return tries;
    await pause(PAUSE_MS);
  }
}

/** One try with node:net: true when the connection is made within the time a try has. */
function connectTo(net, host, port) {
  return () => new Promise((resolve) => {
    const socket = net.connect(port, host);
    let over = false;
    const end = (open) => {
      if (over) return;
      over = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(TRY_TIMEOUT_MS, () => end(false));
    socket.on('connect', () => end(true));
    socket.on('error', () => end(false));
  });
}

async function main([host, port, seconds]) {
  const windowMs = Number(seconds) * 1000;
  if (!host || !Number.isInteger(Number(port)) || !Number.isFinite(windowMs) || windowMs < 0) {
    console.error('usage: probe <host> <port> <seconds>');
    process.exit(2);
  }
  const tries = await tryFor({
    windowMs,
    connect: connectTo(require('node:net'), host, Number(port)),
    now: Date.now,
    pause: ms => new Promise((resolve) => { setTimeout(resolve, ms); }),
  });
  const answer = answerOf(tries, windowMs);
  console.log(`tries: ${lineOf(tries)}`);
  console.log(`answer: ${answer}`);
  process.exit(EXIT[answer]);
}

module.exports = { answerOf, lineOf, tryFor, connectTo, EXIT, PAUSE_MS, TRY_TIMEOUT_MS };

// Given to `node -e`, the first argument is the word the script passes;
// required by a test, the file only gives its functions.
if (process.argv[1] === 'probe') main(process.argv.slice(2));
