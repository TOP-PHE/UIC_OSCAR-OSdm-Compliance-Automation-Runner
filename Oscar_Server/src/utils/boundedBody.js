// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * A fetch answer's body as text, read up to a size: the one bounded reading
 * of the server. Used wherever OSCAR reads an answer whose size it does not
 * choose (a token endpoint, an OSDM API, an AI service, the simulator).
 *
 *   readBody(res, max)   the whole answer; one longer than `max` bytes is an
 *                        error with code ANSWER_TOO_LARGE;
 *   readStart(res, max)  the first `max` bytes of the answer, whatever its
 *                        length.
 *
 * In both, what is past the size is not downloaded: the reader is cancelled.
 * A caller that wants words of its own for an answer too large reads the
 * error's code; it holds no reader of its own.
 */
function tooLarge(max) {
  const err = new Error(`The answer is larger than ${Math.round(max / 1024)} KB; OSCAR does not read it.`);
  err.code = 'ANSWER_TOO_LARGE';
  return err;
}

// The text of an answer with no stream (an empty answer, or an answer object
// without one).
async function textOf(res) {
  return typeof res.text === 'function' ? String(await res.text()) : '';
}

// The stream's chunks, `max` bytes at most in all. `whole` is false for a
// longer answer: the reader is cancelled, and `chunks` hold its first `max`
// bytes.
async function chunksUpTo(reader, max) {
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { chunks, whole: true };
    const room = max - size;
    if (value.byteLength > room) {
      await reader.cancel().catch(() => {});
      if (room > 0) chunks.push(Buffer.from(value).subarray(0, room));
      return { chunks, whole: false };
    }
    chunks.push(Buffer.from(value));
    size += value.byteLength;
  }
}

async function readBody(res, max) {
  if (!res.body) {
    const text = await textOf(res);
    if (Buffer.byteLength(text) > max) throw tooLarge(max);
    return text;
  }
  const { chunks, whole } = await chunksUpTo(res.body.getReader(), max);
  if (!whole) throw tooLarge(max);
  return Buffer.concat(chunks).toString('utf8');
}

async function readStart(res, max) {
  if (!res.body) return Buffer.from(await textOf(res)).subarray(0, max).toString('utf8');
  const { chunks } = await chunksUpTo(res.body.getReader(), max);
  return Buffer.concat(chunks).toString('utf8');
}

module.exports = { readBody, readStart };
