// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * checklist-config-page.test.js — #862: what Test Config's "Provider
 * checklist" box shows. The pure functions are lifted out of the page script
 * by text, as reference-config-page.test.js does.
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { esc } = require('../../public/js/esc');

const FILE = path.resolve(__dirname, '../../public/js/checklist-config.js');
const SOURCE = fs.readFileSync(FILE, 'utf8').replaceAll('\r\n', '\n');
const LINES = SOURCE.split('\n');

function source(name) {
  const start = LINES.findIndex(l => l.startsWith(`function ${name}(`));
  if (start < 0) throw new Error(`${name} not found`);
  const end = LINES.findIndex((l, i) => i > start && l === '}');
  return LINES.slice(start, end + 1).join('\n');
}
const consts = LINES.filter(l => /^const CHECKLIST_[A-Z_]+ = /.test(l)).join('\n');
// Every top-level helper of the page: they call one another.
const names = LINES.map(l => /^function (checklist\w+)\(/.exec(l)).filter(Boolean).map(m => m[1]);
const ctx = vm.createContext({ esc });
vm.runInContext(`${consts}\n${names.map(source).join('\n')}\nthis.api = { ${names.join(', ')} };`, ctx);
const P = ctx.api;

const imported = { id: 'i2', fileName: 'Provider <b>.docx', importedAt: '2026-10-19 08:00:00', importedBy: 'tm@x.com', status: 'waiting' };
const preview = {
  import: imported,
  previous: { kind: 'applied', fileName: 'Provider 1.docx', importedAt: '2026-10-01 09:00:00' },
  answerChanges: [{ question: 'fw.osdmVersion', before: '3.6', after: '3.8' }],
  framework: { changes: [{ path: 'osdmVersion', before: '3.6', after: '3.8' }, { path: 'salesFlows', before: ['SALE'], after: ['SALE', 'REFUND_FULL'] }], unplaced: ['fw.ancillaries.other'], created: false },
  testData: {
    mode: 'add',
    add: [{ type: 'TRAIN', label: 'Sheet 1: IC <x>', operator: 'urn:x:<op>', services: ['IC 1 08:02–08:55', 'IC 3 09:02–09:55'] }, { type: 'JOURNEY', label: 'Journey NRT_IRT', legs: ['A–B IC 1 08:02–08:55', 'B–C IC <9> 10:00'] }],
    remove: [], kept: [{ type: 'TRAIN', label: 'Kept 1', operator: '', services: [] }, { type: 'TRAIN', label: 'Kept 2', operator: 'o', services: ['1 08:00'] }], alreadyThere: 2,
  },
  skipped: ['Journey NRT_NRT: a leg has no station code.'],
  notes: [],
  hash: 'h',
};

describe('#862 the box', () => {
  test('no checklist yet: the import control, labelled', () => {
    const html = P.checklistBoxHtml([]);
    expect(html).toContain('No checklist applied yet.');
    expect(html).toContain('<label for="checklist-file"');
    expect(html).toContain('id="checklist-file" type="file" accept=".docx"');
    expect(html).not.toContain('Imports kept');
  });

  test('the last applied and every import kept, escaped', () => {
    const html = P.checklistBoxHtml([imported, { id: 'i1', fileName: 'Provider 1.docx', importedAt: '2026-10-01 09:00:00', status: 'applied', decidedAt: '2026-10-01 09:05:00' }]);
    expect(html).toContain('Last applied: Provider 1.docx, imported 2026-10-01 09:00:00, applied 2026-10-01 09:05:00.');
    expect(html).toContain('Imports kept (2)');
    expect(html).toContain('Provider &lt;b&gt;.docx — imported 2026-10-19 08:00:00, by tm@x.com — waiting for a decision');
    expect(html).not.toContain('<b>.docx');
  });
});

describe('#862 the preview', () => {
  const html = P.checklistPreviewHtml(preview);

  test('set against the checklist applied before, answers and framework changes in tables', () => {
    expect(html).toContain('Compared with the checklist applied before: Provider 1.docx, imported 2026-10-01 09:00:00.');
    expect(html).toContain('Answers changed (1)');
    expect(html).toContain('<td style="vertical-align:top;border-bottom:1px solid #eceff1;padding:2px 6px;overflow-wrap:anywhere">fw.osdmVersion</td>');
    expect(html).toContain('Test Framework: 2 value(s) change');
    expect(html).toContain('[&quot;SALE&quot;,&quot;REFUND_FULL&quot;]');
    expect(html).toContain('fw.ancillaries.other');
  });

  test('Test Data added, already there, and what could not be built; labels escaped', () => {
    expect(html).toContain('Added (2)');
    // #1779: with the operator and the trains read from the checklist.
    expect(html).toContain('Train set: Sheet 1: IC &lt;x&gt; — operator urn:x:&lt;op&gt; — IC 1 08:02–08:55; IC 3 09:02–09:55');
    expect(html).toContain('Journey: Journey NRT_IRT — A–B IC 1 08:02–08:55; B–C IC &lt;9&gt; 10:00');
    expect(html).toContain('Already there, left as they are: 2.');
    expect(html).toContain('Train set: Kept 1 — no operator code — no train');
    expect(html).toContain('From the checklist, not built:');
    expect(html).toContain('Journey NRT_NRT: a leg has no station code.');
    expect(html).not.toContain('To check:');
    expect(P.checklistPreviewHtml({ ...preview, skipped: [], notes: ['2 train set(s) keep local times'] })).toContain('To check:');
    expect(html).not.toContain('Removed (');
    expect(html).toContain('id="checklist-td-add" name="checklist-td" value="add" data-checklist-action="mode" checked');
  });

  test('every radio has its label', () => {
    for (const id of ['checklist-td-add', 'checklist-td-replace']) expect(html).toContain(`<label for="${id}">`);
  });

  test('the buttons only while the checklist waits', () => {
    expect(html).toContain('data-checklist-action="apply"');
    expect(html).toContain('data-checklist-action="discard"');
    const applied = P.checklistPreviewHtml({ ...preview, import: { ...imported, status: 'applied' } });
    expect(applied).not.toContain('data-checklist-action="apply"');
  });

  test('a first checklist, and replace naming what is removed', () => {
    const first = P.checklistPreviewHtml({ ...preview, previous: null, answerChanges: null, framework: { changes: [], unplaced: [], created: true },
      testData: { mode: 'replace', add: [], remove: [{ type: 'TRAIN', label: 'Old <t>' }], alreadyThere: 0 } });
    expect(first).toContain('No checklist was applied before: everything below is new.');
    expect(first).not.toContain('Answers changed');
    expect(first).toContain('Test Framework (created):</strong> no change.');
    expect(first).toContain('Removed (1)');
    expect(first).toContain('Old &lt;t&gt;');
    expect(first).toContain('value="replace" data-checklist-action="mode" checked');
  });

  test('the checklist imported for the AI analysis is named as such', () => {
    expect(P.checklistPreviewHtml({ ...preview, previous: { kind: 'ai_analysis', fileName: 'ai.docx', importedAt: 'd' } }))
      .toContain('Compared with the checklist imported for the AI analysis: ai.docx');
  });

  test('long values are cut', () => {
    expect(P.checklistValueText('x'.repeat(200))).toBe(`${'x'.repeat(120)}…`);
    expect(P.checklistValueText(null)).toBe('—');
  });
});

describe('#862 the wiring', () => {
  test('Test Managers only, through the page\'s fetch (which names the provider)', () => {
    expect(SOURCE).toContain("if (user.role !== 'test_manager') return;");
    expect(SOURCE).not.toMatch(/innerHTML\s*=\s*[^;]*\$\{(?!.*esc)/);
    expect(SOURCE).toContain('JSON.stringify({ hash: current.hash, ...choices })');
  });

  test('the box is on Test Config, after the reference', () => {
    const html = fs.readFileSync(path.resolve(__dirname, '../../public/scenarios.html'), 'utf8');
    expect(html.indexOf('<div id="checklist-config"></div>')).toBeGreaterThan(html.indexOf('<div id="reference-config"></div>'));
    expect(html).toContain('<script src="/js/checklist-config.js"></script>');
  });
});

describe('#862 an import id read from an answer', () => {
  // #868: import ids are UUIDs (crypto.randomUUID); a check for a number refused every one.
  test('only a UUID goes into a request address', () => {
    const id = '3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c';
    expect(P.checklistIdOf(id)).toBe(id);
    expect(P.checklistIdOf(id.toUpperCase())).toBe(id);
    for (const v of ['../admin', `${id}/discard`, `${id}?x=1`, 7, '12', 0, null, undefined, '', 'abc']) {
      expect(P.checklistIdOf(v)).toBeNull();
    }
  });

  test('every request to an import uses it', () => {
    expect(SOURCE).not.toMatch(/checklists\/\$\{encodeURIComponent/);
    expect(SOURCE.match(/checklistIdOf\(/g).length).toBeGreaterThanOrEqual(4);
  });
});

describe('#862 PR 2 the reference scenarios', () => {
  const scenarios = {
    choice: 'copy',
    copy: [{ code: 'OTST_SALE_ONE_WAY_1ADT', purpose: 'A one-way <sale>', toComplete: ['the overrule code'] }, { code: 'OTST_B', purpose: 'B', toComplete: [] }],
    alreadyThere: ['OTST_C'],
    notDeclared: [{ code: 'OTST_EXCHANGE_1ADT', missing: ['sales flow EXCHANGE_FULL'] }],
    noJourney: [{ code: 'OTST_TWO_LEGS', legs: [2] }],
    noTestData: [],
  };

  test('copied by default: the list, escaped, with what is left to complete; what is not copied and why', () => {
    const html = P.checklistPreviewHtml({ ...preview, scenarios });
    expect(html).toContain('<strong>Reference scenarios</strong>');
    expect(html).toContain('id="checklist-sc-copy" name="checklist-sc" value="copy" data-checklist-action="scenarios" checked');
    expect(html).toContain('<label for="checklist-sc-none">do not copy</label>');
    expect(html).toContain('Copied (2)');
    expect(html).toContain('OTST_SALE_ONE_WAY_1ADT — A one-way &lt;sale&gt; (to complete: the overrule code)');
    expect(html).not.toContain('<sale>');
    expect(html).toContain('Already in the data file, left as they are: 1.');
    expect(html).toContain('OTST_EXCHANGE_1ADT needs sales flow EXCHANGE_FULL');
    expect(html).toContain('OTST_TWO_LEGS: no journey of 2 legs');
  });

  test('a trip specification with no train naming its number and operator code is said apart (#1019)', () => {
    const html = P.checklistScenariosHtml({ ...scenarios, noTestData: ['OTST_X'], noNamedTrain: ['OTST_SALE_ONE_WAY_1ADT_SPEC', 'OTST_SALE_NAMED_PLACE_2ADT'] });
    expect(html).toContain('Not copied, no train set in the Test Data: 1.');
    expect(html).toContain('Not copied, no train of the Test Data names its number and operator code, which a trip specification sends: 2.');
    expect(P.checklistScenariosHtml(scenarios)).not.toContain('names its number and operator code');
  });

  test('"do not copy" says how many could be; unavailable says why', () => {
    const html = P.checklistScenariosHtml({ ...scenarios, choice: 'none' });
    expect(html).toContain('value="none" data-checklist-action="scenarios" checked');
    expect(html).toContain('2 could be copied; none will be.');
    expect(html).not.toContain('Copied (');
    expect(P.checklistScenariosHtml({ choice: 'copy', unavailable: 'The scenario catalogue cannot be read <here>.' }))
      .toContain('The scenario catalogue cannot be read &lt;here&gt;.');
    expect(P.checklistScenariosHtml(undefined)).toBe('');
  });

  test('every choice goes with every preview and with the apply', () => {
    expect(SOURCE).toContain('new URLSearchParams(choices)');
    for (const name of ['testData', 'corrections', 'trips', 'scenarios']) expect(SOURCE).toMatch(new RegExp(`^      ${name}: current\\?`, 'm'));
  });

  test('#1779: a copied scenario names the train it goes on', () => {
    const html = P.checklistScenariosHtml({ ...scenarios, copy: [{ code: 'A', purpose: 'p', on: ['IC <1> 08:02–08:55, operator o', 'IC 2'], toComplete: [] }] });
    expect(html).toContain('A — p [on IC &lt;1&gt; 08:02–08:55, operator o, then exchanged to IC 2]');
  });
});

describe('#1778 what the checklist corrects', () => {
  const corrections = { choice: 'replace', sets: [{ type: 'TRAIN', label: 'Sheet 1: <IC>', what: ['operator a) → a', 'train X 1 08:02 → Y 1 08:02'] }], left: [] };
  const trips = { choice: 'correct', changes: [{ scenarios: ['CODE_1', 'CODE_<2>'], what: ['operator a) → a'] }, { scenarios: [], what: ['operator b → a'] }] };
  const page = (over) => P.checklistPreviewHtml({ ...preview, testData: { ...preview.testData, corrections, ...over.testData }, trips: over.trips || trips });

  test('ticked by default, each named with what changes, escaped', () => {
    const html = page({});
    expect(html).toContain('id="checklist-corrections" data-checklist-action="corrections" checked> <label for="checklist-corrections">replace what an earlier checklist set up and this one gives otherwise (1)</label>');
    expect(html).toContain('Sheet 1: &lt;IC&gt; — operator a) → a; train X 1 08:02 → Y 1 08:02');
    expect(html).toContain('id="checklist-trips" data-checklist-action="trips" checked> <label for="checklist-trips">correct the trips of your scenarios that still hold those values (2)</label>');
    expect(html).toContain('operator a) → a — 2 scenarios: CODE_1, CODE_&lt;2&gt;');
    expect(html).toContain('operator b → a — a trip no scenario uses');
    // One trip may be that of eighty scenarios.
    const many = P.checklistTripsHtml({ choice: 'correct', changes: [{ scenarios: Array.from({ length: 80 }, (_, i) => `S${i}`), what: ['x'] }, { scenarios: ['S0'], what: ['y'] }] });
    expect(many).toContain('x — 80 scenarios: S0, S1, S2, S3, S4, S5, … and 74 more');
    expect(many).toContain('y — 1 scenario: S0');
  });

  test('unticked when kept; what could not be corrected says why; nothing when there is nothing', () => {
    const kept = page({ testData: { corrections: { ...corrections, choice: 'keep', left: [{ label: 'Set', reason: 'a journey <needs> it' }] } }, trips: { ...trips, choice: 'keep' } });
    expect(kept).toContain('data-checklist-action="corrections"> <label');
    expect(kept).toContain('data-checklist-action="trips"> <label');
    expect(kept).toContain('Set: a journey &lt;needs&gt; it');
    const html = P.checklistPreviewHtml(preview);
    expect(html).not.toContain('checklist-corrections');
    expect(html).not.toContain('checklist-trips');
    expect(P.checklistTripsHtml({ choice: 'correct', unavailable: 'cannot be <read>' })).toContain('Trips not looked at: cannot be &lt;read&gt;');
  });
});

describe('what applying asks and says', () => {
  const shown = { testData: { corrections: { sets: [1, 2] } }, trips: { changes: [1, 2, 3] }, scenarios: { copy: [1] } };
  const all = { testData: 'add', corrections: 'replace', trips: 'correct', scenarios: 'copy' };
  const lines = (over, preview = shown) => P.checklistConfirmText(preview, { ...all, ...over }).split('\n\n').slice(1, -1);

  test('the confirmation names what the choices do, and only that', () => {
    expect(P.checklistConfirmText(shown, all)).toBe(['Apply this checklist to the Test Framework and the Test Data, as shown?',
      '2 train set(s) or journey(s) of an earlier checklist are replaced.', '3 trip(s) of your scenarios are corrected.',
      '1 reference scenario(s) are copied into the data file, in no run list.', 'The endpoint and the credentials are not changed.'].join('\n\n'));
    expect(lines({ corrections: 'keep', trips: 'keep', scenarios: 'none' })).toEqual(['No scenario is copied.']);
    expect(lines({ testData: 'replace', scenarios: 'none' })).toEqual(['The trains and journeys now in the Test Data are removed first.', '3 trip(s) of your scenarios are corrected.', 'No scenario is copied.']);
    expect(lines({}, {})).toEqual(['No scenario is copied.']);
  });

  test('after it: what was done, or what was not and why', () => {
    const start = 'The checklist is applied to the Test Framework and the Test Data.';
    expect(P.checklistAppliedText({})).toEqual({ text: start, kind: 'success' });
    expect(P.checklistAppliedText({ trips: { corrected: 3 }, scenarios: { copied: [1, 2] } })).toEqual({ text: `${start} 3 trip(s) corrected. 2 reference scenario(s) copied.`, kind: 'success' });
    expect(P.checklistAppliedText({ trips: { corrected: 0, error: 'Trips not corrected.' }, scenarios: { copied: [], error: 'Not copied.' } }))
      .toEqual({ text: `${start} Trips not corrected. Not copied.`, kind: 'error' });
  });
});

describe('#1779 the trains of the Test Data', () => {
  const data = { operatorCode: 'urn:x:<op>', services: [{ vehicleNumber: 'IC <1>', departureTime: '08:02:00+01:00', arrivalTime: '08:55:00+01:00' }, { vehicleNumber: '', departureTime: '' }] };
  const row = (offerProbe, over) => ({ resource_type: 'TRAIN', label: 'Set <1>', data: { ...data, offerProbe }, ...over });

  test('offered once a checklist is applied, never started by itself', () => {
    expect(P.checklistBoxHtml([imported])).not.toContain('check-trains');
    const html = P.checklistBoxHtml([{ ...imported, status: 'applied' }]);
    expect(html).toContain('data-checklist-action="check-trains"');
    expect(html).toMatch(/three days, then once more/);
    expect(SOURCE.match(/checkTrains\(/g)).toHaveLength(2);   // its definition and the click
  });

  test('each train set with what was read, and what the last check found', () => {
    const html = P.checklistTrainsHtml([row(undefined), row({ probedAt: '2026-12-28T10:00:00Z', findings: [] }), row({ probedAt: '2026-12-28T10:00:00Z', findings: ["Train <A>: not found; the provider's train at 08:02 is B"] }), { resource_type: 'JOURNEY', label: 'J' }]);
    expect(html).toContain('Train set: Set &lt;1&gt; — operator urn:x:&lt;op&gt; — IC &lt;1&gt; 08:02–08:55; no train number');
    expect(html).toContain('Not checked with the provider.');
    expect(html).toContain('Checked 2026-12-28: no difference found.');
    expect(html).toContain('Train &lt;A&gt;: not found; the provider&#39;s train at 08:02 is B');
    expect(html).not.toContain('>J');
    expect(html.match(/<li style/g)).toHaveLength(3);
    expect(P.checklistTrainsHtml([row(undefined, { data: JSON.stringify(data) })])).toContain('IC &lt;1&gt;');
    expect(P.checklistTrainsHtml([row(undefined, { data: 'not json' })])).toContain('no operator code — no train');
    expect(P.checklistTrainsHtml([])).toContain('No train set in the Test Data.');
  });
});
