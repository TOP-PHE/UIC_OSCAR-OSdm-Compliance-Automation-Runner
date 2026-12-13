// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The lines of a process's output, each one whole (#221).
 *
 * A process's output comes in pieces cut anywhere: in the middle of a line,
 * and in the middle of a character. A line is given once it is whole: what
 * follows a piece's last line end waits for the next piece, and for `end()`
 * when the process has ended. So the level of a line, what is masked in it
 * and what is read in it are those of the line the process wrote, never of
 * two halves of it.
 *
 * A line is given up to MAX_LINE_CHARS: one longer is given at that length
 * and the rest of it, to its line end, is left out. An output without a line
 * end therefore keeps no more than that in memory, and what follows the cut
 * is never read as the start of a line.
 */

const { StringDecoder } = require('node:string_decoder');

// The size of a pipe's piece: a line that came whole before comes whole now.
const MAX_LINE_CHARS = 64 * 1024;

/**
 * The reader of one stream. `write(chunk)` takes a piece (a Buffer, or text)
 * and gives each line it completes to `onLine(text)`, without its line end;
 * `end()` gives the last line when it had no line end. An empty line is given
 * as ''.
 */
function lineFeeder(onLine, max = MAX_LINE_CHARS) {
  if (typeof onLine !== 'function') throw new TypeError('lineFeeder: onLine must be a function');
  if (!Number.isInteger(max) || max < 1) throw new TypeError('lineFeeder: max must be a whole number above zero');
  const decoder = new StringDecoder('utf8');
  let held = '';
  // The line being read was given at its maximum: the rest of it is left out.
  let cut = false;

  const whole = (text) => {
    if (cut) { cut = false; return; }
    onLine(text.length > max ? text.slice(0, max) : text);
  };
  const read = (added) => {
    const text = held + added;
    let from = 0;
    for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', from)) {
      whole(text.slice(from, at));
      from = at + 1;
    }
    held = cut ? '' : text.slice(from);
    if (held.length > max) {
      onLine(held.slice(0, max));
      held = '';
      cut = true;
    }
  };

  return {
    write(chunk) {
      read(typeof chunk === 'string' ? chunk : decoder.write(chunk));
    },
    end() {
      const last = held + decoder.end();
      held = '';
      if (last !== '') whole(last);
      cut = false;
    },
  };
}

module.exports = { lineFeeder, MAX_LINE_CHARS };
