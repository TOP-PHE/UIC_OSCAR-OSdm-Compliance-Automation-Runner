/*
Copyright UIC, Union Internationale des Chemins de fer
Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0
*/

/**
 * A provider's answer is data, never instructions. Three kinds of content
 * end the run before the next request is sent (the collection's
 * after-response), each with one failed check and one line tagged
 * "[INTRUSION]" that the OSCAR server reads:
 *
 * - template: "{{" — the test engine fills a "{{name}}" in with the value of
 *   a variable wherever a value is used, and values read from an answer go
 *   into the next requests, the checks and the log;
 * - script: markup meant to run in a browser (a script or frame element, an
 *   event handler attribute inside a tag, a javascript: address) — answers
 *   are shown in reports and pages;
 * - redirect: a 3xx whose Location names a loopback, private or link-local
 *   address, or a scheme other than http(s).
 *
 * What is looked at (#1560): the body as a script reads it — every key and
 * every string of it, however deep, and what each of them decodes to as JSON
 * (#1614), since a script may decode a text once more: a text answer, and a
 * value of an answer it kept and reads back — and, for template text, the
 * name and the value of every header. An answer that cannot be read, or a
 * look that fails, is refused as one that holds template text: nothing shows
 * that it holds none.
 *
 * Only the first kind found in an answer is reported. Every look is linear
 * in the size of the answer. Pure but for its Bruno glue (checkAnswerThreats,
 * answerRefused, stopOnScriptAnswer).
 */

const OPEN = '{' + '{';
const MAX_TAG = 1000;
const MAX_REASON = 160;
// How many times a text is decoded as JSON, counted from the body. The engine
// decodes an answer once before any script sees it, and a script decodes a
// text once more (a text answer to a request it sent, a value it kept and
// reads back): four leaves room.
const MAX_DECODINGS = 4;
// Between two strings of a body, as in its JSON text.
const BETWEEN = '","';
const BYTE_ORDER_MARK = 0xFEFF;

// ── Reading the answer ──────────────────────────────────────────────────────

// ArrayBuffer's own reading of its length: it throws on any value that is not
// an ArrayBuffer, and takes one made outside the script's own context.
const arrayBufferLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get;

// True for an ArrayBuffer, and for nothing that only looks like one. The
// length is asked first, so that an ordinary object costs no thrown error.
function isArrayBuffer(value) {
  try {
    if (typeof value.byteLength !== 'number') return false;
    arrayBufferLength.call(value);
    return true;
  } catch { return false; }
}

// The bytes of an object the engine gives as bytes: a Buffer, any typed
// array, a DataView, an ArrayBuffer. Null for any other object.
function bytesOf(value) {
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return isArrayBuffer(value) ? new Uint8Array(value) : null;
}

// Bytes read as UTF-8 text, as the scripts read them. With neither decoder
// this throws, and the answer is refused as one that cannot be read.
function utf8Text(bytes) {
  if (typeof TextDecoder === 'function') return new TextDecoder().decode(bytes);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
}

// The children of an array or an object, in their order; a key comes before
// its value.
function pushChildren(stack, item) {
  if (Array.isArray(item)) {
    for (const child of item) stack.push(child);
    return;
  }
  for (const key of Object.keys(item)) stack.push(key, item[key]);
}

// The text of an answer body or of its headers, whatever form the engine
// gives them in: a text as it is, bytes as the text they are, and of any
// other value every key and every string it holds, as a script reads them
// (nothing escaped), in the order of the answer and each apart from the next
// as in its JSON text. A loop with a stack of its own, so a value nested
// thousands of levels deep is read like any other; an object already read is
// not read again, so a value that holds itself ends. Numbers, booleans and
// null hold no text.
function stringsOf(value) {
  return stringsIn(value).join(BETWEEN);
}

// The same strings, each by itself, in the order of the answer.
function stringsIn(value) {
  const strings = [];
  const stack = [value];
  const seen = new Set();
  while (stack.length > 0) {
    const item = stack.pop();
    if (typeof item === 'string') strings.push(item);
    else if (item !== null && typeof item === 'object' && !seen.has(item)) {
      seen.add(item);
      const bytes = bytesOf(item);
      if (bytes) strings.push(utf8Text(bytes));
      else pushChildren(stack, item);
    }
  }
  // The stack gives the last child first: read from the end, the strings are
  // in the order of the answer.
  strings.reverse();
  return strings;
}

// The first and the last character of a JSON text that holds text: an
// object, a list or a string. A number, true, false and null hold none.
const JSON_ENDS = { '{': '}', '[': ']', '"': '"' };
const isJsonSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r';

// True when a text starts and ends as the JSON of an object, a list or a
// string does, spaces and a byte order mark aside. Only such a text is
// decoded: any other costs no decoding, and holds no more text decoded.
function readsAsJson(text) {
  let from = text.codePointAt(0) === BYTE_ORDER_MARK ? 1 : 0;
  let to = text.length - 1;
  while (from < to && isJsonSpace(text[from])) from++;
  while (to > from && isJsonSpace(text[to])) to--;
  return to > from && JSON_ENDS[text[from]] === text[to];
}

// What a text decodes to as JSON: { value }. Null for a text that is not the
// JSON of an object, a list or a string. Any other failure of the decoding is
// thrown.
function decodedOf(text) {
  if (!readsAsJson(text)) return null;
  try {
    return { value: JSON.parse(text.codePointAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text) };
  } catch (error) {
    if (error?.name === 'SyntaxError') return null;
    throw error;
  }
}

function statusOf(res) {
  const s = typeof res.getStatus === 'function' ? res.getStatus() : res.status;
  return Number(s) || 0;
}

// The headers of an answer, in the form the engine gives them in.
function headersOf(res) {
  return typeof res.getHeaders === 'function' ? res.getHeaders() : res.headers;
}

// The Location header among the headers of an answer, whatever the case of its name.
function locationOf(headers) {
  for (const name of Object.keys(headers || {})) {
    if (name.toLowerCase() === 'location') {
      const value = headers[name];
      return String(Array.isArray(value) ? value[0] : value || '');
    }
  }
  return '';
}

// ── Template text ───────────────────────────────────────────────────────────

/** True when the answer body holds "{{". */
function holdsTemplate(body) {
  return stringsOf(body).includes(OPEN);
}

// ── Markup meant to run in a browser ────────────────────────────────────────

const ELEMENTS = [['<script', 'a script element'], ['<iframe', 'an iframe element'], ['<object', 'an object element'], ['<embed', 'an embed element']];
const SCHEMES = ['javascript:', 'vbscript:'];
const isLetter = (c) => c >= 'a' && c <= 'z';
const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

// True when the text of one tag ("<img src=x onerror=…") holds an event
// handler attribute: on<letters> after a separator, then "=" (spaces allowed).
function tagHasHandler(tag) {
  let from = 0;
  for (;;) {
    const at = tag.indexOf('on', from);
    if (at < 0) return false;
    from = at + 2;
    const before = tag[at - 1];
    if (!(isSpace(before) || before === '"' || before === '\'' || before === '/')) continue;
    let i = at + 2;
    if (!isLetter(tag[i])) continue;
    while (i < tag.length && isLetter(tag[i])) i++;
    while (i < tag.length && isSpace(tag[i])) i++;
    if (tag[i] === '=') return true;
  }
}

/**
 * What markup meant to run in a browser the text holds: a short neutral
 * reason, or '' when none. A "<" or ">" alone ("Paris <-> Lyon", "a > b")
 * is ordinary text.
 */
function scriptReason(text) {
  const lower = String(text).toLowerCase();
  for (const [element, reason] of ELEMENTS) if (lower.includes(element)) return reason;
  for (const scheme of SCHEMES) if (lower.includes(scheme)) return `a ${scheme} address`;
  // Each tag ends at the next ">" or "<", so the tags never overlap.
  let at = lower.indexOf('<');
  while (at >= 0) {
    const next = lower.indexOf('<', at + 1);
    if (isLetter(lower[at + 1]) && tagHasHandler(tagAt(lower, at, next))) return 'an event handler attribute in a tag';
    at = next;
  }
  return '';
}

// The text of the tag that starts at a "<": up to its ">", to the next "<"
// (-1 when the text holds no other) or to MAX_TAG characters, whichever comes
// first. The ">" is looked for within those characters only: one further away
// ends no tag here, and so each character of the text is read a fixed number
// of times, whatever the text holds (#1718).
function tagAt(lower, at, next) {
  let end = Math.min(at + MAX_TAG, lower.length);
  if (next >= 0) end = Math.min(end, next);
  const tag = lower.slice(at, end);
  const close = tag.indexOf('>');
  return close < 0 ? tag : tag.slice(0, close);
}

/** True when the answer body holds markup meant to run in a browser. */
function holdsScript(body) {
  return scriptReason(stringsOf(body)) !== '';
}

// ── A redirect to a local or private address ────────────────────────────────

function ipv4Parts(host) {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const numbers = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  return numbers.every((n) => n >= 0 && n <= 255) ? numbers : null;
}

function isInternalIpv4(host) {
  const p = ipv4Parts(host);
  if (!p) return false;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127);
}

function isInternalIpv6(host) {
  const h = host.toLowerCase();
  if (h === '::1' || h === '::') return true;
  if (h.startsWith('::ffff:')) {
    const rest = h.slice(7);
    if (rest.includes('.')) return isInternalIpv4(rest);
    // ::ffff:7f00:1 — the IPv4 address written in hexadecimal.
    const words = rest.split(':');
    if (words.length === 2) {
      const value = Number.parseInt(words[0], 16);
      return isInternalIpv4(`${(value >> 8) & 255}.${value & 255}.0.0`);
    }
    return false;
  }
  return /^f[cd][0-9a-f]{0,2}:/.test(h) || /^fe[89ab][0-9a-f]?:/.test(h);
}

function isInternalHost(host) {
  const h = String(host).toLowerCase().replace(/\.$/, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h.startsWith('[') && h.endsWith(']')) return isInternalIpv6(h.slice(1, -1));
  if (h.includes(':')) return isInternalIpv6(h);
  return isInternalIpv4(h);
}

// The scheme and host of an absolute address, without URL when the sandbox lacks it.
function partsOf(location) {
  if (typeof URL === 'function') {
    try {
      const u = new URL(location);
      return { scheme: u.protocol.slice(0, -1).toLowerCase(), host: u.hostname };
    } catch { /* read by hand below */ }
  }
  const colon = location.indexOf(':');
  if (colon <= 0) return null;
  const scheme = location.slice(0, colon).toLowerCase();
  let rest = location.slice(colon + 1);
  if (!rest.startsWith('//')) return { scheme, host: '' };
  rest = rest.slice(2);
  let end = rest.length;
  for (const c of ['/', '?', '#']) { const i = rest.indexOf(c); if (i >= 0 && i < end) end = i; }
  let host = rest.slice(0, end);
  const atSign = host.lastIndexOf('@');
  if (atSign >= 0) host = host.slice(atSign + 1);
  host = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  return { scheme, host };
}

/**
 * Why a redirect is not to be followed: a short neutral reason, or '' when
 * the answer is no redirect or goes to a public http(s) address. A relative
 * Location ("/bookings/1") stays with the provider.
 */
function redirectReason(status, location) {
  if (status < 300 || status > 399 || status === 304) return '';
  const target = String(location || '').trim();
  if (!target) return '';
  if (target.startsWith('/') && !target.startsWith('//')) return '';
  const absolute = target.startsWith('//') ? `http:${target}` : target;
  const parts = partsOf(absolute);
  if (!parts) return '';
  if (parts.scheme !== 'http' && parts.scheme !== 'https') return `a redirect to a ${parts.scheme.slice(0, 20)}: address`;
  if (isInternalHost(parts.host)) return 'a redirect to a loopback, private or link-local address';
  return '';
}

// ── Bruno glue ──────────────────────────────────────────────────────────────

function log(message) {
  try {
    const logger = typeof globalThis.validationLogger === 'function'
      ? globalThis.validationLogger
      : require('./displays.js').validationLogger;
    logger(message);
  } catch {
    console.log(message);
  }
}

function stepNameOf(req) {
  try {
    const name = req && typeof req.getName === 'function' ? String(req.getName() || '') : '';
    return name.replace(/[\r\n[\]]/g, ' ').slice(0, 120);
  } catch { return ''; }
}

// The three answers refused as template text: what the check and the line say of each.
const IN_BODY = 'template text';
const IN_HEADER = 'template text in a header';
const NOT_READ = 'an answer that could not be read';
const TEMPLATE_SAID = {
  [IN_BODY]: 'the answer holds template text',
  [IN_HEADER]: 'a header of the answer holds template text',
  [NOT_READ]: 'the answer could not be read',
};
const TEMPLATE_MESSAGE = {
  [IN_BODY]: 'The answer holds "{' + '{", which the test engine would fill in with its own variables in the next requests.',
  [IN_HEADER]: 'A header of the answer holds "{' + '{", which the test engine would fill in with its own variables where the header is used.',
  [NOT_READ]: 'The answer could not be read, so nothing shows that it holds no template text.',
};
const templateThreat = (reason) => ({ kind: 'template', reason, said: TEMPLATE_SAID[reason] });

const CHECKS = {
  template: {
    name: '[OSDM] The answer holds no template text ("{' + '{")',
    message: (reason) => TEMPLATE_MESSAGE[reason],
  },
  script: {
    name: '[OSDM] The answer holds no markup meant to run in a browser',
    message: (reason) => `The answer holds ${reason}: markup meant to run in a browser.`,
  },
  redirect: {
    name: '[OSDM] The answer does not redirect to a local or private address',
    message: (reason) => `The answer is ${reason}, where a test must never be sent.`,
  },
};

// What a body holds at each level of decoding: its own text, then what each
// of its strings decodes to while it is the JSON of an object, a list or a
// string (#1614: a text answer, and a string anywhere in an answer, since a
// script may keep a value of an answer and read it back decoded), four
// levels from the body. { template, script }: whether a level holds "{{",
// and the first markup meant to run in a browser.
//
// A loop over the values of one level, then of the next: no call of itself.
// A decoding holds less text than the text it was read from, so every level
// is at most the size of the answer, and the look stays linear in it.
function lookAtBody(body) {
  let values = [body];
  let script = '';
  // How many levels were decoded to reach `values`: the last level read is
  // decoded no further, so the loop ends on a level that gave nothing.
  let decodings = 0;
  while (values.length > 0) {
    const decoded = [];
    for (const value of values) {
      const strings = stringsIn(value);
      const text = strings.join(BETWEEN);
      if (text.includes(OPEN)) return { template: true, script };
      script = script || scriptReason(text);
      if (decodings < MAX_DECODINGS) pushDecodings(decoded, strings);
    }
    values = decoded;
    decodings += 1;
  }
  return { template: false, script };
}

// What each of these strings decodes to, for those that are JSON.
function pushDecodings(decoded, strings) {
  for (const text of strings) {
    const found = decodedOf(text);
    if (found) decoded.push(found.value);
  }
}

/**
 * The first threat an answer holds: { kind, reason, said }, or null. A body
 * that cannot be read is a threat. Throws when the look itself fails: the
 * three callers below refuse the answer then.
 */
function threatOf(res) {
  const headers = headersOf(res);
  const redirect = redirectReason(statusOf(res), locationOf(headers));
  if (redirect) return { kind: 'redirect', reason: redirect, said: `the answer is ${redirect}` };
  // Template text in the name or the value of any header. The look for markup
  // stays on the body: a Link header holds angle brackets
  // ("<https://…>; rel=…"), and a false positive suspends a provider's
  // endpoint.
  if (stringsOf(headers).includes(OPEN)) return templateThreat(IN_HEADER);
  let body;
  try { body = typeof res.getBody === 'function' ? res.getBody() : res.body; } catch { return templateThreat(NOT_READ); }
  const found = lookAtBody(body);
  if (found.template) return templateThreat(IN_BODY);
  if (found.script) return { kind: 'script', reason: found.script, said: `the answer holds ${found.script}` };
  return null;
}

// The threat of an answer for the three callers: null without an answer, and
// a look that fails is a threat too (nothing shows that the answer holds none).
function threatOrNotRead(res) {
  if (!res) return null;
  try { return threatOf(res); } catch { return templateThreat(NOT_READ); }
}

// The run's own tag (env var __intrusionTag, hex, written by the OSCAR
// runner): the server takes an intrusion line only when it carries it, so a
// line a scenario's text prints cannot pass for one. Empty in a standalone run.
function intrusionTag() {
  try {
    const tag = String(bru.getEnvVar('__intrusionTag') || '');
    return /^[0-9a-f]{16,64}$/.test(tag) ? tag : '';
  } catch { return ''; }
}

/**
 * The line the OSCAR server reads:
 * "[INTRUSION] tag=<run's tag> kind=<kind> step=<name> [ERROR] <reason>".
 */
function intrusionLine(kind, step, reason, tag = intrusionTag()) {
  const tagged = tag ? `tag=${tag} ` : '';
  return `[INTRUSION] ${tagged}kind=${kind} step=${step} [ERROR] ${String(reason).slice(0, MAX_REASON)}; the run stops here.`;
}

/**
 * Fails one check, logs one "[INTRUSION]" line and stops the run when the
 * answer holds a threat. Returns its kind, or '' when there is none. Never
 * throws.
 */
function checkAnswerThreats(res, bruTest, expectFn, req) {
  const threat = threatOrNotRead(res);
  if (!threat) return '';
  // #1467: the step's own script already refused this answer (answerRefused):
  // one failed check and one line, not two.
  const refused = refusedAt();
  if (refused !== '' && refused === stepNameOf(req)) return threat.kind;
  const check = CHECKS[threat.kind];
  try {
    bruTest(check.name, () => {
      expectFn(false, `${check.message(threat.reason)} The run stops here.`).to.equal(true);
    });
  } catch { /* the check is recorded or not; the run stops either way */ }
  log(intrusionLine(threat.kind, stepNameOf(req), threat.said));
  try { bru.runner.stopExecution(); } catch { /* not in a runner context */ }
  return threat.kind;
}

// The step whose answer its own script refused (answerRefused), kept for the
// collection's look at the same answer, which comes after.
const REFUSED_AT = '__answerRefusedAt';
function refusedAt() {
  try { return String(bru.getVar(REFUSED_AT) || ''); } catch { return ''; }
}

/**
 * For the first line of a request's own after-response script (#1467):
 *
 *   if (require(bru.getEnvVar("library_base") + "answerThreats.js").answerRefused(res, req)) return;
 *
 * The engine runs a request's script before the collection's, and a script
 * that throws ends them all: a look made only by the collection's script
 * comes after the request's script read the answer, or not at all. So each
 * request's script looks first. True when the answer holds a threat: one
 * failed check, one "[INTRUSION]" line, the run stopped, and the script
 * uses nothing of the answer. Never throws.
 */
function answerRefused(res, req) {
  const threat = threatOrNotRead(res);
  if (!threat) {
    // #1626: the first thing read of an answer is its clock (never throws).
    require('./providerClock.js').noteAnswerClock(res, req);
    return false;
  }
  const check = CHECKS[threat.kind];
  const step = stepNameOf(req);
  try {
    require('./testCapture.js').bruTest(check.name, () => {
      throw new Error(`${check.message(threat.reason)} The run stops here.`);
    });
  } catch { /* the check is recorded or not; the run stops either way */ }
  log(intrusionLine(threat.kind, step, threat.said));
  try { bru.setVar(REFUSED_AT, step); } catch { /* not in a runner context */ }
  try { bru.runner.stopExecution(); } catch { /* not in a runner context */ }
  return true;
}

/**
 * The same look at an answer to a request a step's script sends itself
 * (bru.sendRequest: { status, headers, data }), which the collection's
 * after-response never sees: values read from it go into the next requests
 * too. On a threat: one failed check, one "[INTRUSION]" line, the run stopped,
 * and the threat returned, so the caller uses nothing of the answer. Null
 * otherwise. Never throws.
 */
function stopOnScriptAnswer(r, label) {
  if (!r) return null;
  // The answer in the form threatOf() reads, each member read when the look reads it.
  const threat = threatOrNotRead({
    getStatus: () => r.status ?? r.statusCode,
    getHeaders: () => r.headers,
    getBody: () => r.data ?? r.body,
  });
  if (!threat) {
    require('./providerClock.js').noteScriptAnswerClock(r, label);
    return null;
  }
  const check = CHECKS[threat.kind];
  try {
    require('./testCapture.js').bruTest(check.name, () => {
      throw new Error(`${check.message(threat.reason)} The run stops here.`);
    });
  } catch { /* the check is recorded or not; the run stops either way */ }
  const step = `script request ${String(label || '').split('?')[0]}`.replace(/[\r\n[\]]/g, ' ').slice(0, 120);
  log(intrusionLine(threat.kind, step, threat.said));
  try { bru.runner.stopExecution(); } catch { /* not in a runner context */ }
  return threat;
}

module.exports = {
  holdsTemplate, holdsScript, scriptReason, redirectReason, isInternalHost, threatOf, intrusionLine, checkAnswerThreats,
  stopOnScriptAnswer, answerRefused,
};
