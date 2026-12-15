// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * #867: an AI analysis's groups as one Markdown file, each with the failing
 * requests that belong to it (utils/aiAnalysisDownload.js), and the page's
 * button (lifted out of ai-analysis.js by text and run in a vm).
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const DL = require('../../src/utils/aiAnalysisDownload');
const { esc } = require('../../public/js/esc');

const row = (over = {}) => ({ requestId: 1, runId: 'run-1', batchId: 'b1', scenarioCode: 'OTST_A', step: '02. POST Booking',
  method: 'POST', url: 'https://api.provider.example/osdm/bookings', status: 400, failedChecks: ['status is 201'], ...over });

describe('#867 what is written of an address and a body', () => {
  test('an address keeps its path and query, never its host, and no credential in the query', () => {
    expect(DL.pathOf('https://api.provider.example:8443/osdm/bookings/B1?embed=ALL&access_token=t0k&apiKey=k&x=1'))
      .toBe('/osdm/bookings/B1?embed=ALL&access_token=<removed>&apiKey=<removed>&x=1');
    expect(DL.pathOf('{{api_base}}/offers')).toBe('/offers');
    expect(DL.pathOf('/places?client_secret=s')).toBe('/places?client_secret=<removed>');
    expect(DL.pathOf('//other.example/x')).toBe('/x');
    expect(DL.pathOf('')).toBe('');
    expect(DL.hostsOf(['https://API.provider.example/a', 'not a url', null, 'https://api.provider.example/b'])).toEqual(['api.provider.example']);
  });

  test('a JSON body is indented, its credentials removed, the host replaced; personal data is kept', () => {
    const body = DL.bodyText(JSON.stringify({ passengers: [{ firstName: 'Marie', detail: { access_token: 'abc', Requestor: 'r' } }],
      _links: { self: 'https://API.Provider.example/bookings/1' } }), ['api.provider.example']);
    expect(body.json).toBe(true);
    expect(body.text).toContain('\n  "passengers": [');
    expect(body.text).toContain('"firstName": "Marie"');
    expect(body.text).toContain('"access_token": "<removed>"');
    expect(body.text).toContain('"Requestor": "<removed>"');
    expect(body.text).toContain('"self": "https://<host>/bookings/1"');
    expect(body.text.toLowerCase()).not.toContain('provider.example');
    expect(DL.bodyText('<html>api.provider.example</html>', ['api.provider.example'])).toMatchObject({ json: false, text: '<html><host></html>' });
    expect(DL.bodyText(null)).toBeNull();
    expect(DL.bodyText('')).toBeNull();
  });

  test('a body over 20 KB is cut and says how long it was', () => {
    const body = DL.bodyText('x'.repeat(DL.MAX_BODY_CHARS + 10));
    expect(body).toMatchObject({ cut: true, chars: DL.MAX_BODY_CHARS + 10 });
    expect(body.text).toHaveLength(DL.MAX_BODY_CHARS);
  });

  test('a fence is longer than any backtick run of the body, so a body cannot close it', () => {
    expect(DL.fenced('a', 'json')).toBe('```json\na\n```');
    const block = DL.fenced('one ``` two ````` three');
    expect(block.startsWith('``````\n')).toBe(true);
    expect(block.endsWith('\n``````')).toBe(true);
    expect(DL.inlineCode('a`b')).toBe('`` a`b ``');
  });

  test('a deep body is read without recursion', () => {
    const deep = '['.repeat(20000) + ']'.repeat(20000);
    expect(() => DL.bodyText(deep)).not.toThrow();
  });

  test('the file name is the date and the company, in plain characters', () => {
    expect(DL.fileNameOf('2026-10-19T08:00:00.000Z', 'Alpha <Rail> & Co')).toBe('oscar-analysis-2026-10-19-alpha-rail-co.md');
    expect(DL.fileNameOf('x', '')).toBe('oscar-analysis-undated-company.md');
  });
});

describe('#867 which requests belong to a group', () => {
  const group = { steps: ['02. POST Booking'], scenarios: ['OTST_A', 'OTST_B'] };

  test('the first of each run and step, at most three, the others counted', () => {
    const rows = [
      row({ requestId: 1, runId: 'r1' }), row({ requestId: 2, runId: 'r1' }),   // the same run and step: once
      row({ requestId: 3, runId: 'r2' }), row({ requestId: 4, runId: 'r3', scenarioCode: 'OTST_B' }),
      row({ requestId: 5, runId: 'r4' }), row({ requestId: 6, runId: 'r5' }),
      row({ requestId: 7, runId: 'r6', step: '06. POST Fulfillment' }), row({ requestId: 8, runId: 'r7', scenarioCode: 'OTST_C' }),
    ];
    const { chosen, leftOut, matches } = DL.requestsOfGroup(group, rows, ['b1']);
    expect(chosen.map((r) => r.requestId)).toEqual([1, 3, 4]);
    expect(leftOut).toBe(2);
    expect(matches).toBe(5);
  });

  test('a step shortened for the model still matches; no steps = every step; nothing named = none', () => {
    const rows = [row({ requestId: 1, step: '14b. GET Booking Refund Receipt' }), row({ requestId: 2, step: '07. GET Booking' })];
    expect(DL.requestsOfGroup({ steps: ['14b. GET Booking Ref…'], scenarios: [] }, rows).chosen.map((r) => r.requestId)).toEqual([1]);
    expect(DL.requestsOfGroup({ steps: [], scenarios: ['OTST_A'] }, rows).chosen.map((r) => r.requestId)).toEqual([1, 2]);
    expect(DL.requestsOfGroup({ steps: [], scenarios: [] }, rows)).toEqual({ chosen: [], leftOut: 0, matches: 0 });
    expect(DL.requestsOfGroup({ steps: ['…'], scenarios: [] }, rows).chosen).toEqual([]);
  });

  test('two batches compared: the later batch first', () => {
    const rows = [row({ requestId: 1, runId: 'r1', batchId: 'early' }), row({ requestId: 2, runId: 'r2', batchId: 'late' })];
    expect(DL.requestsOfGroup(group, rows, ['early', 'late']).chosen.map((r) => r.requestId)).toEqual([2, 1]);
  });
});

describe('#867 the file', () => {
  const analysis = {
    id: 'a-1', model: 'claude-opus-5-5', createdAt: '2026-10-19 08:00:00', by: 'tm@x.com', batches: ['b1'],
    result: { summary: 'Two problems.', groups: [
      { title: 'Purchaser refused', cause: 'The provider asks a purchaser.', owner: 'provider', why: 'A 400 at booking.',
        action: 'The provider says why.', steps: ['02. POST Booking'], scenarios: ['OTST_A'] },
      { title: 'Nothing matches', cause: 'c', owner: 'odd', why: '', action: '', steps: ['99. Nowhere'], scenarios: [] },
    ] },
  };
  const bodies = { 1: { request: '{"offers":[{"offerId":"O-1"}]}', response: 'plain ```` text' } };

  test('each group as shown on the page, then its requests with bodies in fenced blocks', () => {
    const rows = [row({ requestId: 1 }), row({ requestId: 2, runId: 'r2' })];
    const file = DL.buildMarkdown({ analysis, company: 'Alpha', rows, bodyOf: (id) => bodies[id] || null, hosts: ['api.provider.example'], now: '2026-10-19T09:00:00Z' });
    const t = file.text;
    expect(t).toContain('## 1. Purchaser refused');
    expect(t).toContain('- **Owner:** Provider');
    expect(t).toContain('- **Explanation:** The provider asks a purchaser.');
    expect(t).toContain('- **Evidence:** A 400 at booking.');
    expect(t).toContain('- **Next step:** The provider says why.');
    expect(t).toContain('- **Steps:** 02. POST Booking');
    expect(t).toContain('#### 1.1 OTST_A — 02. POST Booking');
    expect(t).toContain('**Request:** ` POST /osdm/bookings `');
    expect(t).toContain('```json\n{\n  "offers": [');
    expect(t).toContain('**Response:** HTTP 400');
    expect(t).toContain('`````\nplain ```` text\n`````');
    expect(t).toContain('  - status is 201');
    expect(t).toContain('#### 1.2 OTST_A — 02. POST Booking');
    expect(t).toContain('**Request body:** none stored.');
    expect(t).toContain('## 2. Nothing matches');
    expect(t).toContain('- **Owner:** Unclear');
    expect(t).toContain('No failing request of the batch matches');
    expect(t).not.toContain('provider.example');
    expect(file).toMatchObject({ requests: 2, leftOut: 0, stopped: false });
  });

  test('checks and bodies are asked for the requests written only', () => {
    const rows = [1, 2, 3, 4, 5].map((n) => row({ requestId: n, runId: `r${n}`, failedChecks: undefined }));
    const asked = [];
    const file = DL.buildMarkdown({ analysis, company: 'A', rows, now: 'n', bodyOf: (id) => { asked.push(id); return null; }, checksOf: () => ['c'] });
    expect(asked).toEqual([1, 2, 3]);
    expect(file.leftOut).toBe(2);
    expect(file.text).toContain('_2 more failing request(s) of this group left out: the first of each run and step is shown, at most 3._');
  });

  test('the file stops adding requests at its size limit and says so', () => {
    const big = { request: 'y'.repeat(DL.MAX_BODY_CHARS), response: 'z'.repeat(DL.MAX_BODY_CHARS) };
    const many = { ...analysis, result: { summary: 's', groups: Array.from({ length: 120 }, (_, i) => ({ title: `G${i}`, owner: 'oscar', steps: [], scenarios: [`S${i}`] })) } };
    const rows = [];
    for (let i = 0; i < 120; i++) for (let k = 0; k < 3; k++) rows.push(row({ requestId: i * 10 + k, runId: `r${i}-${k}`, scenarioCode: `S${i}` }));
    const file = DL.buildMarkdown({ analysis: many, company: 'A', rows, now: 'n', bodyOf: () => big });
    expect(file.stopped).toBe(true);
    expect(file.text.length).toBeLessThanOrEqual(DL.MAX_FILE_CHARS + 50_000);
    expect(file.text).toContain('_The file reached its size limit');
    expect(file.requests + file.leftOut).toBe(360);
    expect(file.text).toContain('## 120. G119');
  });
});

describe('#867 the page', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', 'ai-analysis.js'), 'utf8');
  const lift = (name) => {
    const lines = src.split('\n');
    const start = lines.findIndex((l) => l.startsWith(`function ${name}(`) || l.startsWith(`async function ${name}(`));
    const end = lines.findIndex((l, i) => i > start && l === '}');
    return lines.slice(start, end + 1).join('\n');
  };
  const consts = src.split('\n').filter((l) => /^const ANALYSIS_ID =/.test(l)).join('\n');
  const ctx = vm.createContext({ esc });
  vm.runInContext(`${consts}\n${lift('analysisIdOf')}\n${lift('downloadButtonHtml')}\n${lift('downloadName')}
this.analysisIdOf = analysisIdOf; this.downloadButtonHtml = downloadButtonHtml; this.downloadName = downloadName;`, ctx);

  test('the button names a valid analysis id only, and says the bodies are not masked', () => {
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const html = ctx.downloadButtonHtml({ id });
    expect(html).toContain(`data-ai-action="an-download" data-id="${id}"`);
    expect(html).toContain('⬇ Download the findings with requests and responses');
    expect(html).toContain('not masked');
    expect(ctx.downloadButtonHtml({ id: '"><img src=x>' })).toBe('');
    expect(ctx.analysisIdOf('../x')).toBeNull();
  });

  test('the file name kept is a plain one', () => {
    expect(ctx.downloadName('attachment; filename="oscar-analysis-2026-10-19-alpha.md"')).toBe('oscar-analysis-2026-10-19-alpha.md');
    expect(ctx.downloadName('attachment; filename="../x y.md"')).toBe('oscar-analysis.md');
  });

  test('the done analysis shows it; the click fetches through the page\'s fetch with the target header', () => {
    expect(src).toContain('${downloadButtonHtml(a)}');
    const dl = lift('downloadAnalysis');
    expect(dl).toContain("'/download', { headers: analysisHeaders() }");
    expect(dl).toContain('const id = analysisIdOf(value);');
    expect(src).toContain("else if (act === 'an-download') job = downloadAnalysis(el.dataset.id);");
  });
});

// A draw of its own seed: the same bodies at every run.
function drawing(seed) {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 4294967296) * n);
  };
}

// Every character whose lower case is not as long as the character is, in
// the Node that runs the tests: asked of each one.
const OTHER_LENGTH = (() => {
  const found = [];
  for (let point = 0; point <= 0x10ffff; point += 1) {
    const char = String.fromCodePoint(point);
    if (char.toLowerCase().length !== char.length) found.push(char);
  }
  return found;
})();
const sameLength = (text) => text.toLowerCase().length === text.length;

const HOSTS = ['api.provider.example', 'auth.provider.example'];
// A host as a body may write it: in lower case, in upper case, in mixed case.
const casesOf = (host) => [host, host.toUpperCase(), host.split('.').map((p) => p[0].toUpperCase() + p.slice(1)).join('.')];

// What withoutHosts() wrote of a body as long as its lower case, before #1620.
function formerWithoutHosts(text, hosts) {
  let out = text;
  for (const host of hosts) {
    const lower = out.toLowerCase();
    let at = lower.indexOf(host);
    let built = '';
    let from = 0;
    while (at >= 0) {
      built += out.slice(from, at) + DL.HOST;
      from = at + host.length;
      at = lower.indexOf(host, from);
    }
    out = built + out.slice(from);
  }
  return out;
}

describe('#1620 a host is left out of a body whatever its case and whatever the letters around it', () => {
  test('the letters tried are those whose lower case is not as long as they are', () => {
    expect(OTHER_LENGTH.length).toBeGreaterThan(0);
  });

  test.each([1, 2, 40, 1000])('a host is left out of a body whatever its case and whatever the letters before it: %i of them', (n) => {
    const [lower, upper, mixed] = casesOf(HOSTS[0]);
    for (const letter of OTHER_LENGTH) {
      const before = letter.repeat(n);
      expect(DL.bodyText(`${before} https://${upper}/a ${lower} ${mixed}/b end`, HOSTS).text)
        .toBe(`${before} https://<host>/a <host> <host>/b end`);
    }
  });

  test('whatever the letters after it and between two hosts, in a body of text and in a JSON body', () => {
    const [a, upperA, mixedA] = casesOf(HOSTS[0]);
    const [, upperB, mixedB] = casesOf(HOSTS[1]);
    for (const letter of OTHER_LENGTH) {
      expect(DL.bodyText(`${upperA}${letter}${mixedB}${letter.repeat(3)}${a} ${upperB}${letter}`, HOSTS).text)
        .toBe(`<host>${letter}<host>${letter.repeat(3)}<host> <host>${letter}`);
      const sent = { origin: `${letter}x`, links: [`https://${upperA}/bookings/1`, `https://${mixedA}/bookings/2`, `https://${upperB}/b`], note: `${letter} ${mixedB} ${letter}` };
      const written = DL.bodyText(JSON.stringify(sent), HOSTS);
      expect(written.json).toBe(true);
      expect(written.text).toBe(JSON.stringify({ origin: `${letter}x`, links: ['https://<host>/bookings/1', 'https://<host>/bookings/2', 'https://<host>/b'],
        note: `${letter} <host> ${letter}` }, null, 2));
    }
  });

  test('a host given in another case is left out the same', () => {
    expect(DL.bodyText('a api.provider.example b API.PROVIDER.EXAMPLE c', ['API.Provider.Example']).text).toBe('a <host> b <host> c');
    for (const letter of OTHER_LENGTH) {
      expect(DL.bodyText(`${letter} api.provider.example ${letter}`, ['Api.Provider.Example']).text).toBe(`${letter} <host> ${letter}`);
    }
  });

  test('a body drawn at random keeps every character but the hosts, each left out where it is', () => {
    const draw = drawing(1620);
    const others = [...OTHER_LENGTH, ' ', '/', '-', '\n', 'q', 'é', 'Σ', 'σ', 'K', '😀'];
    let otherLength = 0;
    for (let i = 0; i < 2000; i += 1) {
      const pieces = [];
      const expected = [];
      const count = 1 + draw(12);
      for (let p = 0; p < count; p += 1) {
        if (draw(3) === 0) {
          const forms = casesOf(HOSTS[draw(HOSTS.length)]);
          pieces.push(forms[draw(forms.length)]);
          expected.push(DL.HOST);
        } else {
          const other = others[draw(others.length)].repeat(1 + draw(3));
          pieces.push(other);
          expected.push(other);
        }
      }
      const text = pieces.join('');
      if (!sameLength(text)) otherLength += 1;
      expect(DL.bodyText(text, HOSTS).text).toBe(expected.join(''));
    }
    expect(otherLength).toBeGreaterThan(300);
  });

  test('a body whose letters are each as long in lower case is written as before', () => {
    const draw = drawing(643);
    const pieces = ['api.', 'provider', '.example', 'API.PROVIDER.EXAMPLE', 'Api.Provider.Example', 'auth.provider.example', 'x', 'é', 'Σ', 'K', '😀', ' ', '/'];
    const hostLists = [HOSTS, ['provider.example', 'api.provider.example'], ['x'], ['api.provider.example', 'provider.example', 'e']];
    for (let i = 0; i < 2000; i += 1) {
      let text = '';
      const count = 1 + draw(15);
      for (let p = 0; p < count; p += 1) text += pieces[draw(pieces.length)];
      const hosts = hostLists[draw(hostLists.length)];
      expect(sameLength(text)).toBe(true);
      expect(DL.bodyText(text, hosts).text).toBe(formerWithoutHosts(text, hosts));
    }
  });

  test('a body is rewritten in a time that grows with it, whatever its letters', () => {
    const letter = OTHER_LENGTH[0];
    const row = (self, next) => `{"origin":"${letter}x","self":"https://${self}/b/1","next":"https://${next}/b/2"},`;
    const rows = 20000;
    const text = row('API.Provider.Example', 'api.provider.example').repeat(rows);
    const expected = row(DL.HOST, DL.HOST).repeat(rows);
    const started = Date.now();
    const written = DL.bodyText(text, HOSTS);
    const took = Date.now() - started;
    // Long texts are compared whole, not printed.
    expect(written.chars).toBe(expected.length);
    expect(written.text === expected.slice(0, DL.MAX_BODY_CHARS)).toBe(true);
    expect(took).toBeLessThan(2000);
  });
});
