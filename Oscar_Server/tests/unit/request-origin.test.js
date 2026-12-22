'use strict';

/**
 * Where a line of the audit trail comes from (#1656).
 *
 * - utils/requestOrigin.js: the address and the browser of a request, and
 *   what a line with no request behind it says.
 * - auditLog(): the line keeps both.
 * - The source, read call by call: every audit call names the request it is
 *   made in, or says why it has none; every writer of the table writes the
 *   two columns.
 */

const fs = require('node:fs');
const path = require('node:path');
const espree = require('espree');
const { get } = require('../../src/db/db');
const { auditLog } = require('../../src/api/helpers/shared');
const { originOf, withoutRequest, originFor, NOT_SAID, MAX_BROWSER } = require('../../src/utils/requestOrigin');

const SRC = path.join(__dirname, '..', '..', 'src');

const aRequest = (over = {}) => ({ ip: '203.0.113.7', headers: { 'user-agent': 'Firefox/140 (test)' }, socket: { remoteAddress: '10.0.0.9' }, ...over });

describe('the address and the browser of a request', () => {
  test('the address is the one Express gives (the trusted proxy\'s), the browser the header', () => {
    expect(originOf(aRequest())).toEqual({ ip: '203.0.113.7', userAgent: 'Firefox/140 (test)' });
  });

  test('without req.ip, the socket\'s address; without either, none', () => {
    expect(originOf(aRequest({ ip: undefined })).ip).toBe('10.0.0.9');
    expect(originOf({ headers: {} })).toEqual({ ip: null, userAgent: null });
  });

  test('a browser that names itself at length is kept to a size', () => {
    const long = 'B'.repeat(MAX_BROWSER + 300);
    const kept = originOf(aRequest({ headers: { 'user-agent': long } })).userAgent;
    expect([kept.length, long.startsWith(kept)]).toEqual([MAX_BROWSER, true]);
  });

  test('what is read cannot be changed afterwards', () => {
    expect(Object.isFrozen(originOf(aRequest()))).toBe(true);
    expect(Object.isFrozen(withoutRequest('a command on the server'))).toBe(true);
  });
});

describe('a line with no request behind it', () => {
  test('keeps no address and says why in place of the browser', () => {
    expect(withoutRequest('a command on the server')).toEqual({ ip: null, userAgent: '(no request: a command on the server)' });
  });

  test('with no reason given, says only that', () => {
    expect(withoutRequest('  ').userAgent).toBe('(no request)');
    expect(withoutRequest().userAgent).toBe('(no request)');
  });

  test('a call that named nothing is said as it is', () => {
    expect(NOT_SAID).toEqual({ ip: null, userAgent: '(no request: not said)' });
  });
});

describe('what an audit line keeps for what it is given', () => {
  test('a request: its address and browser', () => {
    expect(originFor(aRequest())).toEqual({ ip: '203.0.113.7', userAgent: 'Firefox/140 (test)' });
  });

  test('an origin made by the module: that one', () => {
    const stated = withoutRequest('found in a run');
    expect(originFor(stated)).toBe(stated);
    const read = originOf(aRequest());
    expect(originFor(read)).toBe(read);
  });

  test.each([
    ['nothing', undefined],
    ['null', null],
    ['a text', '203.0.113.7'],
    ['an object that only looks like an origin', { ip: '198.51.100.1', userAgent: 'made up' }],
    ['an object whose headers are not an object', { headers: 'user-agent: x' }],
  ])('%s: not said', (_label, from) => {
    expect(originFor(from)).toBe(NOT_SAID);
  });
});

describe('auditLog() keeps the two on its line', () => {
  const lineOf = (event) => get('SELECT email, event_type, ip, user_agent FROM auth_events WHERE event_type = ?', [event]);

  test('made in a request', () => {
    auditLog(null, null, 'who@origin.test', 'origin_test:request', aRequest());
    expect(lineOf('origin_test:request')).toEqual({ email: 'who@origin.test', event_type: 'origin_test:request', ip: '203.0.113.7', user_agent: 'Firefox/140 (test)' });
  });

  test('made with no request, and saying why', () => {
    auditLog(null, null, 'who@origin.test', 'origin_test:stated', withoutRequest('a start-up step'));
    expect(lineOf('origin_test:stated')).toMatchObject({ ip: null, user_agent: '(no request: a start-up step)' });
  });

  test('made without naming either: the line is written, and says so', () => {
    auditLog(null, null, 'who@origin.test', 'origin_test:nothing');
    expect(lineOf('origin_test:nothing')).toMatchObject({ ip: null, user_agent: '(no request: not said)' });
  });

  test('an audit line never stops what writes it', () => {
    expect(() => auditLog('no-such-user', 'no-such-company', 'who@origin.test', 'origin_test:refused', aRequest())).not.toThrow();
    expect(lineOf('origin_test:refused')).toBeUndefined();
  });
});

// ── The source, call by call ────────────────────────────────────────────────

function sourceFiles(dir = SRC) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(file);
    return entry.name.endsWith('.js') ? [file] : [];
  });
}

const nameOf = (file) => path.relative(SRC, file).replaceAll('\\', '/');

/** Every node of a file's syntax tree that `wanted` keeps. */
function nodesOf(file, wanted) {
  const text = fs.readFileSync(file, 'utf8');
  const tree = espree.parse(text, { ecmaVersion: 'latest', sourceType: 'commonjs', loc: true, range: true });
  const found = [];
  const pending = [tree];
  while (pending.length > 0) {
    const node = pending.pop();
    if (wanted(node)) found.push({ node, text: text.slice(node.range[0], node.range[1]), at: `${nameOf(file)}:${node.loc.start.line}` });
    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc' || key === 'range') continue;
      for (const child of Array.isArray(value) ? value : [value]) {
        if (child && typeof child.type === 'string') pending.push(child);
      }
    }
  }
  return found;
}

const calls = (name) => (node) => node.type === 'CallExpression'
  && ((node.callee.type === 'Identifier' && node.callee.name === name)
    || (node.callee.type === 'MemberExpression' && node.callee.property.type === 'Identifier' && node.callee.property.name === name));

/**
 * The audit calls that are not made in a route's own handler, and what their
 * fifth argument is: each one hands on the request its caller gave it.
 */
const HANDED_ON = Object.freeze({
  // dropLapsedInvitation(email, by, from): the routes that invite, place or
  // confirm a person pass their request (checked below).
  'utils/accessRequests.js': 'from',
});

/** What an audit call may give as its origin, said in words when it is not. */
function originProblem(call) {
  const args = call.node.arguments;
  if (args.length !== 5) return `${args.length} arguments: the fifth names the request, or withoutRequest(why)`;
  const from = args[4];
  const file = call.at.slice(0, call.at.lastIndexOf(':'));
  if (from.type === 'Identifier' && from.name === 'req') return null;
  if (from.type === 'Identifier' && HANDED_ON[file] === from.name) return null;
  if (from.type === 'CallExpression' && from.callee.type === 'Identifier' && from.callee.name === 'withoutRequest') {
    const why = from.arguments[0];
    return why && why.type === 'Literal' && typeof why.value === 'string' && why.value.trim() ? null : 'withoutRequest() without its reason';
  }
  return `its origin is ${call.text.slice(from.range[0] - call.node.range[0])}: neither the request nor withoutRequest(why)`;
}

describe('every audit call of the source says where its line comes from', () => {
  const auditCalls = sourceFiles().flatMap((file) => nodesOf(file, calls('auditLog')));

  test('the calls are found', () => {
    expect(auditCalls.length).toBeGreaterThan(90);
    expect(new Set(auditCalls.map((c) => c.at.split(':')[0])).size).toBeGreaterThan(15);
  });

  test('each names the request it is made in, or says why it has none', () => {
    const refused = auditCalls.map((call) => [call.at, originProblem(call)]).filter(([, problem]) => problem);
    expect(refused).toEqual([]);
  });

  test('the rule refuses a call that names nothing, a made-up origin and a reason left empty', () => {
    const problemOf = (line) => {
      const tree = espree.parse(line, { ecmaVersion: 'latest', sourceType: 'commonjs', loc: true, range: true });
      const node = tree.body[0].expression;
      return originProblem({ node, text: line.slice(node.range[0], node.range[1]), at: 'api/routes/example.js:1' });
    };
    expect(problemOf("auditLog(a, b, c, 'event', req)")).toBeNull();
    expect(problemOf("auditLog(a, b, c, 'event', withoutRequest('a start-up step'))")).toBeNull();
    expect(problemOf("auditLog(a, b, c, 'event')")).toMatch(/4 arguments/);
    expect(problemOf("auditLog(a, b, c, 'event', from)")).toMatch(/neither the request nor/);
    expect(problemOf("auditLog(a, b, c, 'event', { ip: null })")).toMatch(/neither the request nor/);
    expect(problemOf("auditLog(a, b, c, 'event', withoutRequest(''))")).toMatch(/without its reason/);
    expect(problemOf('auditLog(a, b, c, \'event\', withoutRequest(why))')).toMatch(/without its reason/);
  });

  test('the request reaches the one call made outside a handler', () => {
    const read = (file) => fs.readFileSync(path.join(SRC, file), 'utf8');
    const helper = read('utils/accessRequests.js');
    expect(helper).toContain('function dropLapsedInvitation(email, by = null, from = null) {');
    expect(helper).toContain('dropLapsedInvitation(found.row.email, null, from);');
    expect(helper.split('dropLapsedInvitation(request.email, by, from);')).toHaveLength(3);
    expect(read('api/routes/admin.js')).toContain('AccessRequests.dropLapsedInvitation(lowerEmail, req.user, req);');
    expect(read('api/routes/admin.js')).toContain('by: req.user, from: req });');
    expect(read('api/routes/company-users.js')).toContain('AccessRequests.dropLapsedInvitation(lowerEmail, req.user, req);');
    expect(read('api/routes/company-users.js')).toContain('AccessRequests.confirmRequest(req.params.id, companyId, role, req.user, req);');
    expect(read('api/routes/auth.js')).toContain('AccessRequests.verifyRequest(req.body.token, req);');
  });
});

describe('every writer of the audit table writes the two columns', () => {
  const texts = Object.fromEntries(sourceFiles().map((file) => [nameOf(file), fs.readFileSync(file, 'utf8')]));
  const writers = Object.entries(texts).filter(([, text]) => text.includes('INTO auth_events'));

  test('the table is written in one place since #1669, and by a command\'s fallback on a database without a trail', () => {
    expect(writers.map(([name]) => name).sort()).toEqual([
      'utils/auditTrailCommand.js',   // a command on a database that has no trail, or without the trail's key
      'utils/auditTrailStore.js',     // every other line: written and tied
    ]);
  });

  test('each INSERT names ip and user_agent', () => {
    for (const [name, text] of writers) {
      const inserts = text.match(/INSERT INTO auth_events \([^)]*\)/g) || [];
      expect([name, inserts.length]).toEqual([name, 1]);
      expect([name, inserts[0]]).toEqual([name, expect.stringContaining('ip, user_agent')]);
    }
  });

  // The lines handed to that place: every call that gives a line written out
  // as an object (it names its eventType).
  const keysOf = (object) => object.properties.map((p) => (p.type === 'SpreadElement' ? '...' : p.key.name));
  const handed = sourceFiles()
    .flatMap((file) => ['write', 'writeOrThrow', 'writeLine', 'writeLineAlone'].flatMap((name) => nodesOf(file, calls(name))))
    .map((call) => ({ ...call, line: call.node.arguments.find((given) => given.type === 'ObjectExpression' && keysOf(given).includes('eventType')) }))
    .filter((call) => call.line);

  test('the files that hand it a line are the known ones: a new one decides where its lines come from', () => {
    expect([...new Set(handed.map((call) => call.at.slice(0, call.at.lastIndexOf(':'))))].sort()).toEqual([
      'api/helpers/sessions.js',   // the sign-in lines: logAuthEvent(), from the request
      'api/helpers/shared.js',     // auditLog()
      'cli/audit-trail.js',        // the trail started again by a command on the server
      'cli/reset-mfa.js',          // a command on the server
      'utils/auditTrail.js',       // the trail's own lines: it starts, a check found it broken
      'utils/intrusion.js',        // a run's finding
    ]);
  });

  test('each line handed names its ip and its userAgent', () => {
    expect(handed.length).toBeGreaterThanOrEqual(7);
    const without = handed.filter(({ line }) => !(keysOf(line).includes('ip') && keysOf(line).includes('userAgent')));
    expect(without.map((call) => call.at)).toEqual([]);
  });

  test('those that have no request say why', () => {
    expect(texts['cli/reset-mfa.js']).toContain("withoutRequest('a command on the server')");
    expect(texts['cli/reset-mfa.js']).toContain('ip: FROM_A_COMMAND.ip, userAgent: FROM_A_COMMAND.userAgent');
    expect(texts['cli/audit-trail.js']).toContain("withoutRequest('a command on the server')");
    expect(texts['cli/audit-trail.js']).toContain('ip: FROM_A_COMMAND.ip, userAgent: FROM_A_COMMAND.userAgent');
    expect(texts['utils/intrusion.js']).toContain("withoutRequest('found in a run')");
    expect(texts['utils/intrusion.js']).toContain('ip: FROM_A_RUN.ip, userAgent: FROM_A_RUN.userAgent');
    expect(texts['utils/auditTrail.js']).toContain('withoutRequest("the server\'s start")');
    expect(texts['utils/auditTrail.js']).toContain("withoutRequest('a check of the audit trail')");
  });

  test('each sign-in line is given its address and browser', () => {
    const signInLines = sourceFiles().flatMap((file) => nodesOf(file, calls('logAuthEvent')));
    expect(signInLines.length).toBeGreaterThan(8);
    const without = signInLines.filter(({ node }) => {
      const given = node.arguments[0];
      if (!given || given.type !== 'ObjectExpression') return true;
      const keys = given.properties.map((p) => (p.type === 'SpreadElement' ? '...' : p.key.name));
      return !keys.includes('...') && !(keys.includes('ip') && keys.includes('userAgent'));
    });
    expect(without.map((c) => c.at)).toEqual([]);
  });

  test('the module loads nothing of the server: the command-line tools use it', () => {
    expect(fs.readFileSync(path.join(SRC, 'utils', 'requestOrigin.js'), 'utf8')).not.toMatch(/\brequire\(/);
  });
});
