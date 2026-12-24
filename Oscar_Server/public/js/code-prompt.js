// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

// ── A sensitive action asks for a code again (#1695) ────────────────────────
// An administrator's action that gives access, takes a protection away,
// deletes data or changes where OSCAR sends something is refused with 403 and
// `code: "mfa_code_needed"` unless a code from the authenticator app was given
// in the last ten minutes in that session (api/middleware/recentCode.js).
//
// This script makes every page that loads it answer that refusal the same
// way: it asks for the code in a small window, gives it to the server, and
// sends the refused request again. The page's own code sees one answer, the
// action's. A code refused is said in the window, which stays open; closing
// the window hands the page the refusal, whose words it shows as any other.
//
// Loaded after nav.js by the administrator's pages (a test lists them). The
// window is made with DOM elements and text only. Browser global
// `OscarCodePrompt`, and CommonJS for the tests, which install nothing.
(function (root) {
  'use strict';

  const CODE_NEEDED = 'mfa_code_needed';
  const GIVE_URL = '/v1/me/mfa/code';
  const GOOD_FOR_MINUTES = 10;
  const TITLE = 'A code is asked for this action';
  const EXPLANATION = 'Enter the 6-digit code from your authenticator app. It is good for '
    + GOOD_FOR_MINUTES + ' minutes: your next actions will not ask again.';
  const NOT_SIX_DIGITS = 'A code is six digits.';
  const NO_ANSWER = 'The code could not be checked. Try again.';

  /** The six digits of a typed code, or '' when it is not one. */
  function cleanCode(text) {
    const digits = String(text || '').replaceAll(/\s/g, '');
    return /^\d{6}$/.test(digits) ? digits : '';
  }

  /** Resolves true for the refusal that asks for a code, false for any other answer. */
  function needsCode(res) {
    if (res?.status !== 403) return Promise.resolve(false);
    return res.clone().json().then((body) => body?.code === CODE_NEEDED, () => false);
  }

  /** A request that can be sent a second time as it is: an address and a text body, or none. */
  function repeatable(input, init) {
    return typeof input === 'string' && (init?.body == null || typeof init.body === 'string');
  }

  /** True when askCode() resolves true; false for anything else, a failure included. */
  async function codeGiven(askCode) {
    try {
      const given = await askCode();
      return given === true;
    } catch {
      return false;
    }
  }

  /**
   * `inner` with the refusal answered: the code is asked once (`askCode()`
   * resolves true when the server took one), then the request is sent again.
   * Several requests refused together share one window.
   */
  function wrap(inner, askCode) {
    let asking = null;
    const forget = () => { asking = null; };
    const askOnce = () => {
      asking = asking || codeGiven(askCode).finally(forget);
      return asking;
    };
    return async function fetchAskingForCode(input, init) {
      const res = await inner(input, init);
      const needed = await needsCode(res);
      if (!needed || !repeatable(input, init)) return res;
      const given = await askOnce();
      return given ? inner(input, init) : res;
    };
  }

  function element(doc, tag, text, className) {
    const el = doc.createElement(tag);
    if (text) el.textContent = text;
    if (className) el.className = className;
    return el;
  }

  /** The window's elements, not yet in the page. */
  function buildWindow(doc) {
    const dialog = element(doc, 'dialog');
    // margin:auto is said here: a page's own reset (margin:0 on everything) would
    // otherwise put the window in the corner instead of the middle.
    dialog.style.cssText = 'margin:auto;border:none;border-radius:10px;padding:22px 24px;max-width:380px;box-shadow:0 8px 32px rgba(0,0,0,.25);font-family:inherit';
    const form = element(doc, 'form');
    form.setAttribute('method', 'dialog');
    const title = element(doc, 'h3', TITLE);
    title.style.cssText = 'margin:0 0 8px;font-size:16px';
    const explanation = element(doc, 'p', EXPLANATION);
    explanation.style.cssText = 'margin:0 0 14px;font-size:13px;line-height:1.45';
    const label = element(doc, 'label', 'Code');
    label.setAttribute('for', 'oscar-code-prompt-field');
    label.style.cssText = 'display:block;font-size:12px;font-weight:700;margin-bottom:4px';
    const field = element(doc, 'input');
    field.id = 'oscar-code-prompt-field';
    field.type = 'text';
    field.setAttribute('inputmode', 'numeric');
    field.setAttribute('autocomplete', 'one-time-code');
    field.setAttribute('maxlength', '12');
    field.style.cssText = 'width:100%;box-sizing:border-box;padding:9px 10px;font-size:18px;letter-spacing:4px;border:1px solid #b0bec5;border-radius:6px';
    const problem = element(doc, 'p');
    problem.setAttribute('role', 'alert');
    problem.style.cssText = 'min-height:18px;margin:8px 0 12px;font-size:12px;color:#c62828';
    const buttons = element(doc, 'div');
    buttons.style.cssText = 'display:flex;gap:10px;justify-content:flex-end';
    const cancel = element(doc, 'button', 'Cancel', 'btn btn-secondary');
    cancel.type = 'button';
    const confirm = element(doc, 'button', 'Confirm', 'btn btn-primary');
    confirm.type = 'submit';
    buttons.append(cancel, confirm);
    form.append(title, explanation, label, field, problem, buttons);
    dialog.append(form);
    return { dialog, form, field, problem, cancel, confirm };
  }

  /** The words of a refused code: the server's own, else a plain sentence. */
  async function refusalWords(res) {
    try {
      const body = await res.json();
      return (typeof body?.detail === 'string' && body.detail) || NO_ANSWER;
    } catch {
      return NO_ANSWER;
    }
  }

  /**
   * Gives one typed code to the server through `send`. Resolves true when it
   * was taken; otherwise the window says why, and it resolves false.
   */
  async function giveCode(view, send, code) {
    view.confirm.disabled = true;
    view.problem.textContent = '';
    try {
      const res = await send(GIVE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
      if (res.ok) return true;
      view.problem.textContent = await refusalWords(res);
    } catch {
      view.problem.textContent = NO_ANSWER;
    }
    return false;
  }

  /**
   * Shows the window. `done(given)` is called once: true when the server took
   * a code, false when the window was closed without one.
   */
  function openWindow(doc, send, done) {
    const view = buildWindow(doc);
    let over = false;
    const end = (given) => {
      if (over) return;
      over = true;
      if (view.dialog.open && typeof view.dialog.close === 'function') view.dialog.close();
      view.dialog.remove();
      done(given);
    };
    // A typed code is given to the server; one it refuses leaves the window
    // ready for the next.
    const submitted = async () => {
      const code = cleanCode(view.field.value);
      if (!code) {
        view.problem.textContent = NOT_SIX_DIGITS;
        return;
      }
      const taken = await giveCode(view, send, code);
      if (taken) end(true);
      if (over) return;
      view.confirm.disabled = false;
      view.field.value = '';
      view.field.focus();
    };
    const notChecked = () => { view.problem.textContent = NO_ANSWER; };
    view.form.addEventListener('submit', (event) => {
      event.preventDefault();
      submitted().catch(notChecked);
    });
    view.cancel.addEventListener('click', () => end(false));
    view.dialog.addEventListener('cancel', () => end(false));
    view.dialog.addEventListener('close', () => end(false));
    doc.body.append(view.dialog);
    if (typeof view.dialog.showModal === 'function') view.dialog.showModal();
    else view.dialog.setAttribute('open', '');
    view.field.focus();
  }

  /**
   * askCode() for a page: shows the window, gives each typed code to the
   * server through `send` (a fetch that does not ask), and resolves true once
   * one is taken, false when the window is closed without one.
   */
  function promptIn(doc, send) {
    return function askCode() {
      return new Promise((resolve) => { openWindow(doc, send, resolve); });
    };
  }

  /** Puts the answer to the refusal on the page's fetch, once. */
  function install(global) {
    if (global.__oscarCodePrompt || typeof global.fetch !== 'function' || !global.document) return false;
    const inner = global.fetch.bind(global);
    global.fetch = wrap(inner, promptIn(global.document, inner));
    global.__oscarCodePrompt = true;
    return true;
  }

  const api = { CODE_NEEDED, GIVE_URL, GOOD_FOR_MINUTES, cleanCode, needsCode, repeatable, wrap, promptIn, install };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.OscarCodePrompt = api;
    install(root);
  }
}(globalThis));
