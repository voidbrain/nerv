// @ts-check
// F-166-T10: a result reads To check until the owner marks it (F-166-T36: evaluated) in the dialog; the Summary
// counts them.
// F-166-T08: Open result opens a large dialog over the page; Escape or Close closes it.
// F-166-T06 (from the F-166-T02 test): Open result on the Summary tab, in Chrome (run `npm run build` first): one card per project with its label,
// open steps (yours among them), agent runway, harness version and last audit, then its periodic reviews with last
// and next run, an overdue one said in words; Italian and English; axe clean; phone width. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, svgStill } from './fixtures/axe.mjs';

// F-166-T13: the Summary draws the charts; axe cannot decide their SVG text, which test/work-graph.browser.mjs measures
// with textContrast (F-149-T01).
const CHART_SVG = 'measured by textContrast against the chart background';
const AXE = axeRun('nerv-live-index-card', {
  // F-166-T14: a mark glyph beside its screen-reader word; axe cannot decide symbols, textContrast measures them.
  '[data-testid="li-summary-projects"] .bx-data-table-mark-btn':
    'measured by textContrast in test/workshop-summary.browser.mjs',
  // F-166-T24: the project panel's table of procedures takes the same marks.
  '[data-testid="li-summary-procedures"] .bx-data-table-mark':
    'measured by textContrast in test/workshop-summary.browser.mjs',
  'bx-donut-chart svg': CHART_SVG,
  'bx-stacked-bar-chart svg': CHART_SVG,
  'bx-sunburst-chart svg': CHART_SVG,
});
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      tab: 'Summary',
      overdue: 'overdue',
      kind: 'Keep the rules working', // F-166-T09 (deliberate): reviews named by what they do
      result: 'Open result',
      close: 'Close',
      toCheck: 'To check',
      // F-166-T18 (deliberate): the count counts findings too, so it says To check
      count: 'To check: 1',
      none: 'To check: 0',
      // F-166-T36 (deliberate): one mark per result, Mark as evaluated, then Evaluated ✓
      accept: 'Mark as evaluated',
      accepted: 'Evaluated ✓',
    },
  ],
  [
    'it',
    {
      tab: 'Riepilogo',
      overdue: 'in ritardo',
      kind: 'Regole in ordine',
      result: 'Apri risultato',
      close: 'Chiudi',
      toCheck: 'Da controllare',
      count: 'Da controllare: 1',
      none: 'Da controllare: 0',
      accept: 'Segna come valutato',
      accepted: 'Valutato ✓',
    },
  ],
])) {
  test(`the Summary tab opens a review's result document (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-summary-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-summary-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const node = (id, state, /** @type {string | null} */ ownerKind = null) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title: `Invented step ${id}`,
      state,
      ownerKind,
      areas: ['core'],
      area: 'core',
      remainingHours: 1,
      dependsOn: [],
      source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        node('alpha:F-001-T01', 'available'),
        node('alpha:F-001-T02', 'locked', 'decision'),
        node('beta:F-002-T01', 'done'),
      ],
      edges: [],
      repos: [
        { id: 'alpha', emoji: '🅰️', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexRunway: () => ({
        state: 'ready',
        runway: [{ repo: 'alpha', agentHours: 3.5, atLeast: true, unestimated: [], blocks: [], unblockOwnerHours: 1 }],
        nothingToDo: [],
        unknown: [],
      }),
      workshopDoc: (repo, file) =>
        repo === 'alpha' && file === 'docs/audits/2026-12-02-full.md'
          ? { state: 'ready', html: '<h1>Invented audit</h1><p>Nothing found.</p>' }
          : { state: 'missing', reason: 'no such file' },
      liveIndexHealth: () => ({
        state: 'ready',
        projects: [
          {
            repo: 'alpha',
            harnessVersion: '11.1.0',
            lastAudit: '2026-12-02',
            reviews: [
              {
                kind: 'audit',
                last: '2026-12-02',
                days: 7,
                due: '2026-12-09',
                overdue: false,
                result: 'docs/audits/2026-12-02-full.md',
              },
              { kind: 'maintenance', last: '2026-11-20', days: 7, due: '2026-11-27', overdue: true },
            ],
          },
          { repo: 'beta', harnessVersion: null, lastAudit: null, reviews: [] },
        ],
      }),
    });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const card = (repo) => `document.querySelector('[data-testid="li-summary-project"][data-repo="${repo}"]')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-summary"]')`, 30000);
        // the language arrives from the service just after the first render
        await until(
          `document.querySelector('[data-testid="li-tab-summary"]').textContent.trim() === ${JSON.stringify(words.tab)}`,
          10000,
        );
        await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
        // F-166-T07 (deliberate, owner 2026-12-05): the numbers moved to one table; a project's reviews open when chosen
        const choose = `[...document.querySelectorAll('[data-testid="li-summary-projects"] tbody tr')].find((r) => r.textContent.includes('Alpha'))?.querySelector('button')`;
        await until(`!!${choose}`, 10000);
        await evaluate(`${choose}.click()`);
        await until(`!!${card('alpha')}`, 10000);
        const alpha = await evaluate(`${card('alpha')}.textContent.replace(/\\s+/g, ' ')`);
        for (const part of ['🅰️ Alpha', words.kind]) assert.ok(alpha.includes(part), `${part} in "${alpha}"`);
        // F-166-T15 (deliberate, owner 2026-12-05): the next date as NERV writes it, not ISO
        assert.match(alpha, /\b27 (Nov|nov)/, alpha);
        // F-166-T24 (deliberate, owner 2026-12-08): the panel is a table; an overdue review is its mark, said in words.
        assert.ok(
          (
            await evaluate(
              `${card('alpha')}.querySelector('[data-testid="li-summary-procedures"] [data-state="overdue"]')?.textContent ?? ''`,
            )
          ).includes(words.overdue),
          'an overdue review is said in words',
        );
        const mark = `${card('alpha')}.querySelector('[data-testid="li-summary-mark"]')`;
        assert.equal(await evaluate(`${mark}?.textContent.trim()`), words.toCheck, 'a result reads To check');
        const count = `document.querySelector('[data-testid="li-summary-to-check"]')?.textContent.trim()`;
        assert.equal(await evaluate(count), words.count);
        // F-166-T24: Open result is an action in the panel table's Actions column.
        const buttons = `[...${card('alpha')}.querySelectorAll('[data-testid="li-summary-procedures"] button.bx-data-table-action')].filter((b) => b.textContent.trim() === ${JSON.stringify(words.result)})`;
        assert.equal(await evaluate(`${buttons}.length`), 1, 'only the review with a result has the button');
        assert.equal(await evaluate(`${buttons}[0].textContent.trim()`), words.result);
        await evaluate(`${buttons}[0].click()`);
        // F-166-T08 (deliberate, owner 2026-12-05): the result opens in a large dialog over the page, not on the card;
        // the dialog's title is an h2, so the document's h1 becomes an h3
        const doc = `document.querySelector('dialog[open] [data-testid="li-summary-doc"]')`;
        await until(`!!${doc}?.querySelector('h3')`, 10000);
        assert.equal(await evaluate(`${doc}.querySelector('h3').textContent`), 'Invented audit');
        assert.match(
          await evaluate(`document.querySelector('dialog[open]').textContent`),
          /docs\/audits\/2026-12-02-full\.md/,
          'the dialog names its file',
        );
        const wide = await evaluate(
          `document.querySelector('dialog[open]').getBoundingClientRect().width / innerWidth`,
        );
        assert.ok(wide >= 0.7, `the dialog is large: ${wide}`);
        assert.equal(await evaluate(`!!document.activeElement?.closest('dialog[open]')`), true, 'focus moves into it');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the result open');
        // Escape closes it and focus returns to Open result
        await page('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Escape',
          code: 'Escape',
          windowsVirtualKeyCode: 27,
        });
        await page('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: 'Escape',
          code: 'Escape',
          windowsVirtualKeyCode: 27,
        });
        // closed, and the page has drawn it closed (the document is gone), before it opens again
        await until(
          `!document.querySelector('dialog[open]') && !document.querySelector('[data-testid="li-summary-doc"]')`,
          10000,
        );
        assert.equal(await evaluate(`document.activeElement === ${buttons}[0]`), true, 'focus returns to the opener');
        await evaluate(`${buttons}[0].click()`);
        const close = `document.querySelector('dialog[open] [data-testid="li-summary-doc-close"]')`;
        await until(`!!${close}`, 10000);
        assert.equal(await evaluate(`${close}.textContent.trim()`), words.close);
        // the dialog's close event comes a task after Close: open again only once it has come
        await evaluate(
          `document.querySelector('dialog[open]').addEventListener('close', () => (window.__closed = true), { once: true })`,
        );
        await evaluate(`${close}.querySelector('button').click()`);
        await until(`!document.querySelector('dialog[open]') && window.__closed === true`, 10000);
        // mark it evaluated with a note: the dialog closes, the review reads Evaluated with the note, nothing to check
        await evaluate(`${buttons}[0].click()`);
        const note = `document.querySelector('dialog[open] [data-testid="li-summary-mark-note"] input')`;
        await until(`!!${note}`, 10000);
        await evaluate(
          `(() => { const i = ${note}; i.value = 'Invented note'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
        );
        const accept = `document.querySelector('dialog[open] [data-testid="li-summary-evaluate"]')`;
        assert.equal(await evaluate(`${accept}.textContent.trim()`), words.accept);
        await evaluate(`${accept}.querySelector('button').click()`);
        await until(`!document.querySelector('dialog[open]')`, 10000);
        await until(`${mark}?.textContent.includes(${JSON.stringify(words.accepted)})`, 10000);
        assert.match(await evaluate(`${mark}.textContent`), /Invented note/);
        await until(`${count} === ${JSON.stringify(words.none)}`, 10000);
        // The card scrolls inside itself on a wide screen and focus went back to Open result further down; axe cannot
        // decide the contrast of text the scroll edge cuts, so it reads the tab from its top, as the other Summary tests do.
        await evaluate(`document.querySelectorAll('nerv-live-index-card .li-body').forEach((p) => (p.scrollTop = 0))`);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the Summary tab');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`document.documentElement.scrollWidth <= 391`, 10000);
        await svgStill(evaluate, 'nerv-live-index-card');
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the phone');
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
}
