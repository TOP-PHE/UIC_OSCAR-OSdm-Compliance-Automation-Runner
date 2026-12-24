// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The page's answer to "this action asks for a code" (#1695),
 * public/js/code-prompt.js: the window that asks for the code, and the
 * refused request sent again. Run here with a stand-in for the page: the
 * elements keep what the script sets on them and the events it listens to.
 */

const fs = require('node:fs');
const path = require('node:path');
const P = require('../../public/js/code-prompt.js');

const SOURCE = fs.readFileSync(path.join(__dirname, '../../public/js/code-prompt.js'), 'utf8');

const answer = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  clone() { return this; },
  json: body === undefined ? async () => { throw new SyntaxError('not JSON'); } : async () => body,
});
const REFUSAL = () => answer(403, { status: 403, code: P.CODE_NEEDED, detail: 'This action asks for a code.' });
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** An element that keeps what is set on it. Markup cannot be set: only text. */
function fakeElement(tag) {
  const listeners = {};
  const el = {
    tag, children: [], attributes: {}, style: {}, textContent: '', className: '', value: '', disabled: false,
    open: false, removed: false, focused: 0,
    setAttribute(name, value) { el.attributes[name] = String(value); },
    append(...nodes) { el.children.push(...nodes); },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    fire(type, event = {}) { for (const fn of listeners[type] || []) fn({ preventDefault() { event.prevented = true; }, ...event }); return event; },
    focus() { el.focused += 1; },
    remove() { el.removed = true; },
    showModal() { el.open = true; el.modal = true; },
    close() { el.open = false; el.fire('close'); },
  };
  Object.defineProperty(el, 'innerHTML', { set() { throw new Error('markup set on an element'); } });
  return el;
}

function fakePage({ modal = true } = {}) {
  const made = [];
  const doc = {
    body: fakeElement('body'),
    createElement(tag) {
      const el = fakeElement(tag);
      if (tag === 'dialog' && !modal) { el.showModal = undefined; el.close = undefined; }
      made.push(el);
      return el;
    },
  };
  const find = (tag) => made.filter((el) => el.tag === tag);
  const view = () => {
    const dialogs = find('dialog');
    const buttons = find('button').slice(-2);
    return {
      dialog: dialogs.at(-1), form: find('form').at(-1), field: find('input').at(-1),
      problem: find('p').at(-1), cancel: buttons[0], confirm: buttons[1], title: find('h3').at(-1),
      explanation: find('p').at(-2), windows: dialogs.length,
    };
  };
  return { doc, view };
}

describe('the refused request, sent again once a code is given', () => {
  test('an answer that is not the refusal is handed over as it is', async () => {
    for (const res of [answer(200, { ok: true }), answer(404, { detail: 'Not found' }), answer(403, { detail: 'Administrators only' }), answer(403)]) {
      const inner = jest.fn(async () => res);
      const ask = jest.fn(async () => true);
      expect(await P.wrap(inner, ask)('/v1/admin/users', { method: 'POST', body: '{}' })).toBe(res);
      expect(inner).toHaveBeenCalledTimes(1);
      expect(ask).not.toHaveBeenCalled();
    }
  });

  test('the refusal: the code is asked, then the same request is sent again and its answer handed over', async () => {
    const done = answer(200, { deleted: true });
    const inner = jest.fn().mockResolvedValueOnce(REFUSAL()).mockResolvedValueOnce(done);
    const ask = jest.fn(async () => true);
    const init = { method: 'DELETE' };
    expect(await P.wrap(inner, ask)('/v1/admin/companies/1', init)).toBe(done);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(inner.mock.calls).toEqual([['/v1/admin/companies/1', init], ['/v1/admin/companies/1', init]]);
  });

  test('the window closed without a code: the page gets the refusal, and nothing is sent again', async () => {
    const refusal = REFUSAL();
    const inner = jest.fn(async () => refusal);
    for (const ask of [async () => false, async () => undefined, async () => 'yes', async () => { throw new Error('no window'); }]) {
      inner.mockClear();
      expect(await P.wrap(inner, ask)('/v1/admin/config', { method: 'PATCH', body: '{}' })).toBe(refusal);
      expect(inner).toHaveBeenCalledTimes(1);
    }
  });

  test('requests refused together share one window, and each is sent again', async () => {
    let give;
    const ask = jest.fn(() => new Promise((resolve) => { give = resolve; }));
    const inner = jest.fn(async () => (give && inner.given ? answer(200, {}) : REFUSAL()));
    const fetching = P.wrap(inner, ask);
    const both = Promise.all([fetching('/v1/admin/users/a', { method: 'DELETE' }), fetching('/v1/admin/users/b', { method: 'DELETE' })]);
    await settle();
    expect(ask).toHaveBeenCalledTimes(1);
    inner.given = true;
    give(true);
    expect((await both).map((res) => res.status)).toEqual([200, 200]);
    expect(inner).toHaveBeenCalledTimes(4);
  });

  test('a later refusal asks again: the window is not remembered as answered', async () => {
    const inner = jest.fn(async () => REFUSAL());
    const ask = jest.fn(async () => false);
    const fetching = P.wrap(inner, ask);
    await fetching('/v1/admin/users/a', { method: 'DELETE' });
    await fetching('/v1/admin/users/a', { method: 'DELETE' });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  test('a request sent again that is refused again is handed over: no second window', async () => {
    const inner = jest.fn(async () => REFUSAL());
    const ask = jest.fn(async () => true);
    const res = await P.wrap(inner, ask)('/v1/admin/users/a', { method: 'DELETE' });
    expect(res.status).toBe(403);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(inner).toHaveBeenCalledTimes(2);
  });

  test('a request that cannot be sent twice as it is is not asked for: the page gets the refusal', async () => {
    const refusal = REFUSAL();
    const inner = jest.fn(async () => refusal);
    const ask = jest.fn(async () => true);
    const fetching = P.wrap(inner, ask);
    expect(await fetching({ url: '/v1/admin/users' }, {})).toBe(refusal);
    expect(await fetching('/v1/admin/users', { method: 'POST', body: { stream: true } })).toBe(refusal);
    expect(ask).not.toHaveBeenCalled();
    expect(P.repeatable('/v1/admin/users', undefined)).toBe(true);
    expect(P.repeatable('/v1/admin/users', { method: 'POST', body: '{"a":1}' })).toBe(true);
  });

  test('the word is read from a 403 only, and only as the word', async () => {
    expect(await P.needsCode(answer(403, { code: P.CODE_NEEDED }))).toBe(true);
    expect(await P.needsCode(answer(403, { code: 'other' }))).toBe(false);
    expect(await P.needsCode(answer(403, null))).toBe(false);
    expect(await P.needsCode(answer(401, { code: P.CODE_NEEDED }))).toBe(false);
    expect(await P.needsCode(undefined)).toBe(false);
  });
});

describe('the window that asks for the code', () => {
  const taken = () => jest.fn(async () => answer(200, { good_for_seconds: 600 }));

  test('says what is asked, in text, with a field for a one-time code', async () => {
    const { doc, view } = fakePage();
    P.promptIn(doc, taken())();
    await settle();
    const v = view();
    expect(doc.body.children).toEqual([v.dialog]);
    expect(v.dialog.modal).toBe(true);
    // In the middle of the page, whatever the page's own style reset does to margins.
    expect(v.dialog.style.cssText).toContain('margin:auto');
    expect(v.title.textContent).toBe('A code is asked for this action');
    expect(v.explanation.textContent).toContain('6-digit code from your authenticator app');
    expect(v.explanation.textContent).toContain(`${P.GOOD_FOR_MINUTES} minutes`);
    expect(v.field.attributes).toMatchObject({ inputmode: 'numeric', autocomplete: 'one-time-code' });
    expect(v.problem.attributes.role).toBe('alert');
    expect([v.cancel.textContent, v.cancel.type, v.confirm.textContent, v.confirm.type]).toEqual(['Cancel', 'button', 'Confirm', 'submit']);
    expect(v.field.focused).toBe(1);
  });

  test('a code typed with spaces is given to the server as six digits, and the window closes', async () => {
    const { doc, view } = fakePage();
    const send = taken();
    const asked = P.promptIn(doc, send)();
    const v = view();
    v.field.value = ' 123 456 ';
    const event = v.form.fire('submit');
    expect(event.prevented).toBe(true);
    expect(await asked).toBe(true);
    expect(send).toHaveBeenCalledWith(P.GIVE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"code":"123456"}' });
    expect([v.dialog.open, v.dialog.removed]).toEqual([false, true]);
  });

  test('what is not six digits is said, and nothing is sent', async () => {
    const { doc, view } = fakePage();
    const send = taken();
    P.promptIn(doc, send)();
    const v = view();
    for (const typed of ['', '12345', '1234567', 'abcdef', '12 34']) {
      v.field.value = typed;
      v.form.fire('submit');
      expect([typed, v.problem.textContent]).toEqual([typed, 'A code is six digits.']);
    }
    expect(send).not.toHaveBeenCalled();
    expect(v.dialog.open).toBe(true);
  });

  test('a code the server refuses: its words are shown, the window stays, and the next code is taken', async () => {
    const { doc, view } = fakePage();
    const send = jest.fn()
      .mockResolvedValueOnce(answer(403, { detail: 'That code is not right. <b>Type</b> the code your app shows now.' }))
      .mockResolvedValueOnce(answer(200, {}));
    let result = 'pending';
    P.promptIn(doc, send)().then((given) => { result = given; });
    const v = view();
    v.field.value = '111111';
    v.form.fire('submit');
    expect(v.confirm.disabled).toBe(true);
    await settle();
    expect(v.problem.textContent).toBe('That code is not right. <b>Type</b> the code your app shows now.');
    expect([v.dialog.open, v.dialog.removed, v.confirm.disabled, v.field.value, result]).toEqual([true, false, false, '', 'pending']);
    expect(v.field.focused).toBe(2);
    v.field.value = '222222';
    v.form.fire('submit');
    await settle();
    expect(result).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  });

  test('a paused account, an answer without words, no answer at all: each is said', async () => {
    const { doc, view } = fakePage();
    const send = jest.fn()
      .mockResolvedValueOnce(answer(429, { detail: 'Too many wrong codes. Codes are paused for 15 minutes.' }))
      .mockResolvedValueOnce(answer(500))
      .mockResolvedValueOnce(answer(403, { detail: 42 }))
      .mockRejectedValueOnce(new Error('network'));
    P.promptIn(doc, send)();
    const v = view();
    const seen = [];
    for (let i = 0; i < 4; i += 1) {
      v.field.value = '123456';
      v.form.fire('submit');
      await settle();
      seen.push(v.problem.textContent);
      expect(v.confirm.disabled).toBe(false);
    }
    expect(seen).toEqual([
      'Too many wrong codes. Codes are paused for 15 minutes.',
      'The code could not be checked. Try again.',
      'The code could not be checked. Try again.',
      'The code could not be checked. Try again.',
    ]);
    expect(v.dialog.open).toBe(true);
  });

  test.each([
    ['the Cancel button', (v) => v.cancel.fire('click')],
    ['the Escape key', (v) => v.dialog.fire('cancel')],
    ['the window closed otherwise', (v) => v.dialog.fire('close')],
  ])('%s: no code was given, and the window is taken away', async (_name, close) => {
    const { doc, view } = fakePage();
    const send = taken();
    const asked = P.promptIn(doc, send)();
    close(view());
    expect(await asked).toBe(false);
    expect(view().dialog.removed).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  test('once a code is taken, closing the window changes nothing of the answer', async () => {
    const { doc, view } = fakePage();
    const asked = P.promptIn(doc, taken())();
    const v = view();
    v.field.value = '123456';
    v.form.fire('submit');
    expect(await asked).toBe(true);
    v.cancel.fire('click');
    v.dialog.fire('cancel');
    expect(await asked).toBe(true);
  });

  test('a code still being checked when the window is closed is not written into a window that is gone', async () => {
    const { doc, view } = fakePage();
    let answerNow;
    const send = jest.fn(() => new Promise((resolve) => { answerNow = resolve; }));
    const asked = P.promptIn(doc, send)();
    const v = view();
    v.field.value = '123456';
    v.form.fire('submit');
    v.cancel.fire('click');
    expect(await asked).toBe(false);
    answerNow(answer(403, { detail: 'That code is not right.' }));
    await settle();
    expect(v.field.focused).toBe(1);
  });

  test('a browser without modal windows still shows it', async () => {
    const { doc, view } = fakePage({ modal: false });
    const asked = P.promptIn(doc, taken())();
    const v = view();
    expect(v.dialog.attributes.open).toBe('');
    v.cancel.fire('click');
    expect(await asked).toBe(false);
  });

  test('each time it is asked, a new window', async () => {
    const { doc, view } = fakePage();
    const ask = P.promptIn(doc, taken());
    const first = ask();
    view().cancel.fire('click');
    await first;
    ask();
    expect(view().windows).toBe(2);
  });
});

describe('on a page', () => {
  test('the page\'s fetch answers the refusal, once installed; installing twice changes nothing more', async () => {
    const { doc, view } = fakePage();
    const pageFetch = jest.fn().mockResolvedValueOnce(REFUSAL()).mockResolvedValueOnce(answer(200, {})).mockResolvedValueOnce(answer(200, { done: true }));
    const page = { fetch: pageFetch, document: doc };
    expect(P.install(page)).toBe(true);
    const installed = page.fetch;
    expect(installed).not.toBe(pageFetch);
    expect(P.install(page)).toBe(false);
    expect(page.fetch).toBe(installed);

    const acting = page.fetch('/v1/admin/users/a', { method: 'DELETE' });
    await settle();
    const v = view();
    v.field.value = '123456';
    v.form.fire('submit');
    expect((await acting).status).toBe(200);
    expect(pageFetch.mock.calls.map((c) => c[0])).toEqual(['/v1/admin/users/a', P.GIVE_URL, '/v1/admin/users/a']);
  });

  test('nothing is installed where there is no page or no fetch', () => {
    expect(P.install({ fetch: async () => answer(200) })).toBe(false);
    expect(P.install({ document: {} })).toBe(false);
  });

  test('the script sets text only: no markup, and no storage', () => {
    for (const word of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'localStorage', 'sessionStorage', 'eval(']) {
      expect([word, SOURCE.includes(word)]).toEqual([word, false]);
    }
  });

  test('the six digits of a typed code', () => {
    expect(P.cleanCode('123456')).toBe('123456');
    expect(P.cleanCode(' 123 456\n')).toBe('123456');
    for (const not of ['', null, undefined, '12345', '1234567', '12345a', String.fromCodePoint(0xFF11).repeat(6)]) expect(P.cleanCode(not)).toBe('');
  });
});
