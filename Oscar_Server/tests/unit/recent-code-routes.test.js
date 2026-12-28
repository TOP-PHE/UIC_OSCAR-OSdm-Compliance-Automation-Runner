// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * Which of the administrator's routes ask for a recent code (#1695).
 *
 * Read from the routers server.js mounts under /v1/admin: a route that
 * writes either names the guard (requireRecentCode) first in its own chain,
 * or is listed here as not asking, with its reason. A new route that writes
 * fails this test until it is one or the other. The OpenAPI document's list
 * (openapi/code-asked.js) and the pages that load the window's script are
 * held to the same routes.
 */

const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '../../src');
const PUBLIC = path.join(__dirname, '../../public');
const SERVER = fs.readFileSync(path.join(SRC, 'server.js'), 'utf8');

const { ASKS, ONLY_WHEN, NOTE, withCodeAsked } = require('../../src/api/openapi/code-asked');
const { requireRecentCodeWhen, CODE_NEEDED } = require('../../src/api/middleware/recentCode');
const RecentCode = require('../../src/utils/recentCode');
const spec = require('../../src/api/openapi');
const Page = require('../../public/js/code-prompt.js');

// The administrator's routes that write and do not ask, each with its reason.
const NOT_ASKING = {
  'POST /v1/admin/users/{id}/reset-password': 'answers 403 whatever is sent: a password is its owner\'s (#1460)',
  'POST /v1/admin/users/{id}/send-reset': 'the link goes to the account\'s owner only',
  'POST /v1/admin/access-requests/{id}/refuse': 'refuses an access',
  'POST /v1/admin/companies': 'makes a company with no one in it',
  'PATCH /v1/admin/companies/{id}': 'renames a company',
  'POST /v1/admin/test-email': 'sends the test e-mail',
  'POST /v1/admin/audit-trail/check': 'reads the audit trail',
};

const WRITES = new Set(['post', 'put', 'patch', 'delete']);
const GUARDS = new Set(['requireRecentCode', 'requireRecentCodeSometimes']);
const MOUNT = /^app\.use\('(\/v1\/admin[^']*)',\s*require\('\.\/api\/routes\/([^']+)'\)\)/gm;
const asOpenApi = (p) => p.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
const join = (mount, route) => (route === '/' ? mount : `${mount}${route}`);

/** Every route that writes under /v1/admin: its key and the names of its own chain. */
function administratorWrites() {
  const found = [];
  for (const [, mount, file] of SERVER.matchAll(MOUNT)) {
    const router = require(path.join(SRC, 'api/routes', file));
    for (const layer of router.stack) {
      if (!layer.route) continue;
      for (const method of Object.keys(layer.route.methods).filter((m) => WRITES.has(m))) {
        const chain = layer.route.stack.filter((l) => l.method === method).map((l) => l.handle.name);
        found.push({ key: `${method.toUpperCase()} ${asOpenApi(join(mount, layer.route.path))}`, chain });
      }
    }
  }
  return found;
}

const writes = administratorWrites();
const asking = writes.filter((route) => route.chain.some((name) => GUARDS.has(name)));

describe('the administrator\'s routes that write', () => {
  test('server.js mounts the five routers this test reads', () => {
    const files = [...SERVER.matchAll(MOUNT)].map((m) => m[2]).sort();
    // admin-components (#1757) has no route that writes: it is read with the others so that one added there is met.
    expect(files).toEqual(['admin', 'admin-account-review', 'admin-audit-trail', 'admin-components', 'admin-simulator']);
    expect(writes.length).toBeGreaterThanOrEqual(26);
  });

  test('each one names the guard, or is listed as not asking: never both, never neither', () => {
    const neither = writes.filter((r) => !asking.includes(r) && !Object.hasOwn(NOT_ASKING, r.key)).map((r) => r.key);
    const both = asking.filter((r) => Object.hasOwn(NOT_ASKING, r.key)).map((r) => r.key);
    expect({ neither, both }).toEqual({ neither: [], both: [] });
  });

  test('a route listed as not asking exists, and says why', () => {
    const keys = new Set(writes.map((r) => r.key));
    for (const [key, reason] of Object.entries(NOT_ASKING)) {
      expect([key, keys.has(key)]).toEqual([key, true]);
      expect(reason.length).toBeGreaterThan(10);
    }
  });

  test('the guard is the first of the route\'s own chain: nothing is read or checked before it', () => {
    for (const route of asking) expect([route.key, GUARDS.has(route.chain[0])]).toEqual([route.key, true]);
  });

  test('one route asks for some requests only, and it is the one the document says', () => {
    const sometimes = asking.filter((r) => r.chain.includes('requireRecentCodeSometimes')).map((r) => r.key);
    expect(sometimes).toEqual(Object.keys(ONLY_WHEN));
  });

  test('a guard for some requests asks only those', () => {
    const next = jest.fn();
    requireRecentCodeWhen(() => false)({ user: { id: 'nobody' } }, {}, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(requireRecentCodeWhen(() => true).name).toBe('requireRecentCodeSometimes');
  });
});

describe('the OpenAPI document', () => {
  test('lists the routes that name the guard, and no other', () => {
    expect([...ASKS].sort()).toEqual(asking.map((r) => r.key).sort());
    expect(new Set(ASKS).size).toBe(ASKS.length);
  });

  test('each of them says so in its description and in its 403', () => {
    for (const key of ASKS) {
      const [method, route] = key.split(' ');
      const entry = spec.paths[route][method.toLowerCase()];
      expect([key, entry.description.includes(CODE_NEEDED)]).toEqual([key, true]);
      expect([key, entry.description.includes('/v1/me/mfa/code')]).toEqual([key, true]);
      expect([key, entry.responses[403].description.includes(CODE_NEEDED)]).toEqual([key, true]);
    }
  });

  test('what an entry said before is kept in front of the sentence', () => {
    const entry = spec.paths['/v1/admin/users/{id}/generate-reset-link'].post;
    expect(entry.responses[403].description).toMatch(/^Administrators only; a platform account only/);
    expect(entry.description.endsWith(NOTE)).toBe(true);
    expect(entry.description.length).toBeGreaterThan(NOTE.length + 20);
  });

  test('the route that asks for one decision only says which', () => {
    const entry = spec.paths['/v1/admin/ai-access-requests/{id}/{decision}'].post;
    expect(entry.description).toContain('When the decision is approve: asks for a code');
  });

  test('a route that does not ask says nothing of a code', () => {
    for (const key of Object.keys(NOT_ASKING)) {
      const [method, route] = key.split(' ');
      expect([key, JSON.stringify(spec.paths[route][method.toLowerCase()]).includes(CODE_NEEDED)]).toEqual([key, false]);
    }
  });

  test('the route where the code is given is described', () => {
    const entry = spec.paths['/v1/me/mfa/code'].post;
    expect(entry.description).toContain(CODE_NEEDED);
    expect(Object.keys(entry.responses).sort()).toEqual(['200', '400', '401', '403', '409', '429']);
  });

  test('a listed route that is not described stops the document', () => {
    expect(() => withCodeAsked({})).toThrow(/asks for a recent code and is not described/);
    expect(() => withCodeAsked({ '/v1/admin/users': { get: {} } })).toThrow(/POST \/v1\/admin\/users/);
  });

  test('the entries of the modules are not changed in place', () => {
    const paths = { ...spec.paths };
    const before = JSON.stringify(paths['/v1/admin/users'].post);
    withCodeAsked(paths);
    expect(JSON.stringify(paths['/v1/admin/users'].post)).toBe(before);
  });
});

describe('the pages', () => {
  const pages = fs.readdirSync(PUBLIC).filter((name) => name.endsWith('.html'));
  // The addresses of the scripts a page loads, in order: what follows each
  // `<script src="`, up to the closing quote. Plain text, no pattern.
  const OPENING = '<script src="';
  const scriptsOf = (html) => html.split(OPENING).slice(1).map((rest) => rest.slice(0, rest.indexOf('"')));
  const namesAdminRoutes = (src) => src.startsWith('/js/') && fs.readFileSync(path.join(PUBLIC, src), 'utf8').includes('/v1/admin');

  test('a page whose own scripts call the administrator\'s routes loads the window\'s script, right after nav.js', () => {
    const calling = [];
    for (const page of pages) {
      const scripts = scriptsOf(fs.readFileSync(path.join(PUBLIC, page), 'utf8'));
      if (!scripts.some(namesAdminRoutes)) continue;
      calling.push(page);
      expect([page, scripts[scripts.indexOf('/nav.js') + 1]]).toEqual([page, '/js/code-prompt.js']);
    }
    expect(calling.sort()).toEqual(['admin-dashboard.html', 'admin-review.html', 'admin-simulator.html', 'admin.html']);
  });

  test('no other page loads it', () => {
    const loading = pages.filter((page) => fs.readFileSync(path.join(PUBLIC, page), 'utf8').includes('/js/code-prompt.js'));
    expect(loading.sort()).toEqual(['admin-dashboard.html', 'admin-review.html', 'admin-simulator.html', 'admin.html']);
  });

  test('the page and the server use the same word, the same route and the same ten minutes', () => {
    expect(Page.CODE_NEEDED).toBe(CODE_NEEDED);
    expect(Page.GOOD_FOR_MINUTES * 60).toBe(RecentCode.GOOD_FOR_SECONDS);
    expect(Object.keys(spec.paths)).toContain(Page.GIVE_URL);
    // The route itself: POST /code of the router server.js mounts at /v1/me/mfa.
    expect(SERVER).toMatch(/^app\.use\('\/v1\/me\/mfa',\s*require\('\.\/api\/routes\/me-mfa'\)\)/m);
    const own = require(path.join(SRC, 'api/routes/me-mfa')).stack.filter((l) => l.route).map((l) => `${Object.keys(l.route.methods)[0]} ${l.route.path}`);
    expect(own).toContain('post /code');
    expect(Page.GIVE_URL).toBe('/v1/me/mfa/code');
  });
});
