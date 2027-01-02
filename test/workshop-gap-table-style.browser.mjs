// @ts-check
// B-292 (owner 2026-12-09: "Gap review table in summary: fix in column has breaks, explain accept decline has break
// and are white in simple dark orange; missing and evidence are not weighted; can have a link button or something
// instead of all link evidence", corrected: "keep the evidence, just not all link"): in Simple · Dark · Orange the
// Fix-in cell and each action keep one line, the actions take the theme's tokens (never white), Missing reads as the
// row's title and Evidence as muted body; the evidence is plain text, and the record and step IDs in it are links in
// the row's panel that open the task panel. Italian and English; axe clean; phone width. In Chrome (run `npm run build`
// first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { readGapAnswer } from '../src/workshop-gaps.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, svgStill } from './fixtures/axe.mjs';

const CHART_SVG = 'measured by textContrast against the chart background';
const AXE = axeRun('[data-testid="li-summary-gaps"]', {
  'bx-donut-chart svg': CHART_SVG,
  'bx-sunburst-chart svg': CHART_SVG,
  'bx-stacked-bar-chart svg': CHART_SVG,
});
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, tab] of /** @type {const} */ ([
  ['en', 'Summary'],
  ['it', 'Riepilogo'],
])) {
  test(
    `the Gap review table reads in the theme, one line per label, plain evidence (${language})`,
    {
      timeout: 180000,
    },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-gap-style-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-gap-style-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          {
            id: 'alpha:F-001-T02',
            repo: 'alpha',
            stepId: 'F-001-T02',
            parent: 'F-001',
            kind: 'step',
            title: 'Invented step alpha:F-001-T02',
            state: 'available',
            areas: ['core'],
            area: 'core',
            remainingHours: 1,
            dependsOn: [],
            source: {
              repo: 'alpha',
              file: 'docs/work/tasks/F-001-T02.json',
              commit: null,
              url: 'https://github.com/example/alpha/blob/main/docs/work/tasks/F-001-T02.json',
            },
          },
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: '🅰️', label: 'Alpha Project With A Long Name' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexGaps: () => ({
          state: 'ready',
          ...readGapAnswer({
            version: 1,
            gaps: [
              {
                kind: 'No estimate',
                where: 'alpha:F-001-T02',
                evidence: 'F-001-T02 has no estimate, and its record F-001 names none either',
                proposal: 'alpha: estimate F-001-T02',
              },
            ],
          }),
        }),
      });
      const token = 's'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const table = `document.querySelector('[data-testid="li-gap-table"]')`;
      const cell = (/** @type {number} */ n) =>
        `${table}.querySelector('tbody tr:not(.bx-data-table-panel-row) td:nth-child(${n})')`;
      /** A token's colour as the page computes it, inside the table. */
      const token_ = (/** @type {string} */ name) =>
        `(() => { const p = document.createElement('i'); p.style.color = 'var(${name})'; ${table}.append(p); const c = getComputedStyle(p).color; p.remove(); return c; })()`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="li-tab-summary"]')`, 30000);
          await evaluate(
            `localStorage.setItem('nerv.workspace.theme', JSON.stringify({ theme: 'simple', mode: 'dark', accent: 'orange' }))`,
          );
          await page('Page.reload', {});
          await until(
            `document.querySelector('[data-testid="li-tab-summary"]')?.textContent.trim() === ${JSON.stringify(tab)}`,
            30000,
          );
          await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
          await until(`!!${cell(5)}?.querySelector('button.bx-data-table-action')`, 10000);

          // The actions take the theme's raised surface and text, never Bricks' light defaults.
          const actions = `[...${cell(5)}.querySelectorAll('button.bx-data-table-action')]`;
          const panel2 = await evaluate(token_('--panel2'));
          const text = await evaluate(token_('--text'));
          for (const [bg, fg] of await evaluate(
            `${actions}.map((b) => [getComputedStyle(b).backgroundColor, getComputedStyle(b).color])`,
          )) {
            assert.equal(bg, panel2, 'an action sits on --panel2');
            assert.equal(fg, text, 'an action reads in --text');
          }
          // One line each: Fix in, and every action's label (the actions wrap as whole buttons).
          assert.equal(await evaluate(`getComputedStyle(${cell(4)}).whiteSpace`), 'nowrap', 'Fix in on one line');
          for (const ws of await evaluate(`${actions}.map((b) => getComputedStyle(b).whiteSpace)`))
            assert.equal(ws, 'nowrap', 'an action label on one line');
          // F-181-T49: NERV's own rule still reaches the actions. Bricks keeps them on one line too, so the computed style
          // alone would not tell.
          assert.equal(
            await evaluate(
              `(() => { const own = [...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r.selectorText?.includes('li-gap-table') && r.style.whiteSpace === 'nowrap'); return ${actions}.every((b) => own.some((r) => b.matches(r.selectorText))); })()`,
            ),
            true,
            "NERV's rule names the class Bricks gives an action",
          );
          // Missing is the row's title; Evidence is muted body.
          assert.ok(Number(await evaluate(`getComputedStyle(${cell(2)}).fontWeight`)) >= 600, 'Missing in bold');
          assert.equal(await evaluate(`getComputedStyle(${cell(3)}).color`), await evaluate(token_('--muted')));
          // B-292-T02: the evidence is plain text; its IDs are links in the row's panel, to the task panel.
          assert.equal(await evaluate(`${cell(3)}.querySelector('a')`), null, 'no link in the evidence cell');
          assert.match(await evaluate(`${cell(3)}.textContent`), /F-001-T02 has no estimate/);
          await evaluate(
            `${table}.querySelector('tbody tr:not(.bx-data-table-panel-row) td:first-child button').click()`,
          );
          await until(`!!document.querySelector('[data-testid="li-gap-panel"]')`, 10000);
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('[data-testid="li-gap-panel"] [data-testid="li-gap-record"]')].map((b) => b.dataset.ref)`,
            ),
            ['alpha:F-001-T02', 'alpha:F-001-T02', 'alpha:F-001'],
          );
          // An ID inside a sentence reads as a link: underlined, no frame, no box of its own in the line.
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('[data-testid="li-gap-panel"] [data-testid="li-gap-record"]')].map((e) => { const b = e.matches('button') ? e : e.querySelector('button'); const s = getComputedStyle(b); return [s.textDecorationLine, s.borderTopWidth, s.paddingLeft]; })`,
            ),
            Array(3).fill(['underline', '0px', '0px']),
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe');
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
    },
  );
}
