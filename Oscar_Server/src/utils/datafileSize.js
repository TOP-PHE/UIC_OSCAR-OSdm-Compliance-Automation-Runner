// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * datafileSize.js — how large a data file is once stored (#1717).
 *
 * A data file is stored as JSON indented by four spaces (datafileWrite.js):
 * every value on a line of its own, behind four spaces per level of nesting.
 * So the size of the stored text depends on the nesting of what came in, not
 * only on its size. What a writer receives is bounded (5 MB); this bounds
 * what it stores:
 *
 *  - MAX_LEVELS: levels of nesting under the root. The data files in use have
 *    six at most.
 *  - MAX_STORED_CHARS: characters of the stored text, four times the largest
 *    body a writer receives. The data files in use are stored as 1.5 to 2
 *    times their compact text.
 *
 * Both are read by counting, never by building the text, without recursion
 * (the nesting is the sender's choice) and with at most one frame per level
 * in memory. The count stops at the first bound passed. Pure.
 */

const INDENT = 4;
const MAX_LEVELS = 24;
const MAX_STORED_CHARS = 20 * 1024 * 1024;

const isContainer = (v) => v !== null && typeof v === 'object' && typeof v.toJSON !== 'function';
// What JSON.stringify leaves out of an object, and writes as null in a list.
const isLeftOut = (v) => v === undefined || typeof v === 'function' || typeof v === 'symbol';

/** The characters JSON.stringify writes for a value that is not a list or an object. */
function plainChars(value) {
  const text = JSON.stringify(value);
  return typeof text === 'string' ? text.length : 4;      // what is left out reads "null" in a list
}

/** A list or an object being counted: its entries, and where the count is in them. */
function frameOf(value, level) {
  if (Array.isArray(value)) return { list: value, keys: null, size: value.length, at: 0, level };
  const keys = Object.keys(value).filter((key) => !isLeftOut(value[key]));
  return { list: value, keys, size: keys.length, at: 0, level };
}

/** The brackets, line ends and indentation of a list or object of `size` entries at `level`. */
function shellChars(frame) {
  const { size, level } = frame;
  if (size === 0) return 2;                               // [] or {}
  return 2 * size + INDENT * level + 2 + size * INDENT * (level + 1);
}

/** The next entry of a list or object being counted, and the characters its name takes ("name": ). */
function takeEntry(frame) {
  const key = frame.keys === null ? frame.at : frame.keys[frame.at];
  frame.at += 1;
  return { entry: frame.list[key], nameChars: frame.keys === null ? 0 : JSON.stringify(key).length + 2 };
}

/**
 * What `value` is once stored: { chars, levels, over }.
 * `chars` is the length of JSON.stringify(value, null, 4) and `levels` the
 * deepest nesting under the root, both exact when `over` is null. `over` is
 * 'levels' or 'size' when a bound was passed: the count stopped there, and
 * `chars` and `levels` are then what had been counted.
 */
function storedSize(value, { maxLevels = MAX_LEVELS, maxChars = MAX_STORED_CHARS } = {}) {
  if (!isContainer(value)) return { chars: plainChars(value), levels: 0, over: null };
  const stack = [frameOf(value, 0)];
  let chars = shellChars(stack[0]);
  let levels = 0;
  while (stack.length > 0 && chars <= maxChars) {
    const frame = stack.at(-1);
    if (frame.at >= frame.size) { stack.pop(); continue; }
    const { entry, nameChars } = takeEntry(frame);
    chars += nameChars;
    if (!isContainer(entry)) { chars += plainChars(entry); continue; }
    levels = Math.max(levels, frame.level + 1);
    if (levels > maxLevels) return { chars, levels, over: 'levels' };
    const inner = frameOf(entry, frame.level + 1);
    chars += shellChars(inner);
    stack.push(inner);
  }
  return { chars, levels, over: chars > maxChars ? 'size' : null };
}

/** 'levels', 'size' or null: the bound a data file passes once stored. */
function sizeProblem(datafile, limits) {
  return storedSize(datafile, limits).over;
}

const megabytes = (chars) => Math.round(chars / (1024 * 1024));

/** The sentence for a data file that is not stored, or null. */
function sizeRefusal(datafile, limits = {}) {
  const over = sizeProblem(datafile, limits);
  if (over === null) return null;
  if (over === 'levels') {
    return `This data file cannot be saved: it is nested more than ${limits.maxLevels ?? MAX_LEVELS} levels deep, where a data file made in Test Config has fewer than ten. Nothing was changed.`;
  }
  return `This data file cannot be saved: once stored it would be larger than ${megabytes(limits.maxChars ?? MAX_STORED_CHARS)} MB. Nothing was changed.`;
}

/** Thrown by the one writer of the stored file for a data file past a bound. */
class DatafileSizeError extends Error {
  constructor(over) {
    super(`The data file is past its ${over === 'levels' ? 'nesting' : 'stored size'} bound and was not written.`);
    this.name = 'DatafileSizeError';
    this.code = 'EDATAFILESIZE';
    this.over = over;
  }
}

module.exports = { INDENT, MAX_LEVELS, MAX_STORED_CHARS, storedSize, sizeProblem, sizeRefusal, DatafileSizeError };
