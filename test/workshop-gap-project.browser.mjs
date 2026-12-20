// @ts-check
// Gap review project column: shows the owning project's icon and name on one line without wrapping ("Pro ject"),
// never an empty or wrong project badge when `where` omits or capitalises the repo prefix. EN and IT; axe clean.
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
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const CHART_SVG = 'measured by textContrast against the chart background';
const AXE = axeRun('nerv-live-index-card', {
  'bx-donut-chart svg': CHART_SVG,
  'bx-sunburst-chart svg': CHART_SVG,
  'bx-stacked-bar-chart svg': CHART_SVG,
});
const NO_FINDINGS = { violations: [], undecided: [] };

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `Gap review project column shows icon + name on one line without wrong badge (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-gap-proj-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-gap-proj-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          {
            id: 'nerv:F-001-T01',
            repo: 'nerv',
            stepId: 'F-001-T01',
            parent: 'F-001',
            kind: 'step',
            title: 'Invented step',
            state: 'available',
            areas: ['core'],
            area: 'core',
            remainingHours: 1,
            dependsOn: [],
          },
        ],
        edges: [],
        repos: [
          { id: 'nerv', emoji: '𖣂', label: 'NERV' },
          { id: 'bricks', emoji: '🧱', label: 'Bricks' },
        ],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexRunway: () => ({ state: 'ready', runway: [], nothingToDo: [], unknown: [] }),
        liveIndexHealth: () => ({ state: 'ready', projects: [] }),
        liveIndexGaps: () => ({
          state: 'ready',
          ...readGapAnswer({
            version: 1,
            gaps: [
              {
                kind: 'No next step',
                where: 'F-021',
                evidence: 'F-021 has no open step',
                proposal: 'bricks: add the next step to F-021, or verify and close it',
              },
              {
                kind: 'No estimate',
                where: 'Bricks:F-022',
                evidence: 'F-022 has no estimate',
                proposal: 'bricks: estimate F-022',
              },
            ],
            notServed: [],
          }),
        }),
      });
      const token = 'g'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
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
          await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
          await until(
            `document.querySelectorAll('[data-testid="li-gap-table"] tbody tr:not(.bx-data-table-panel-row)').length === 2`,
            10000,
          );

          const cells = await evaluate(`(() => {
          const table = document.querySelector('[data-testid="li-gap-table"] table');
          const th = table.querySelector('thead th:first-child');
          const thRange = document.createRange();
          thRange.selectNodeContents(th);
          const rows = [...table.querySelectorAll('tbody tr:not(.bx-data-table-panel-row)')].map((tr) => {
            const td = tr.querySelector('td:first-child');
            return {
              text: td.textContent.replace(/\\s+/g, ' ').trim(),
              height: Math.round(td.getBoundingClientRect().height),
              whiteSpace: getComputedStyle(td).whiteSpace,
            };
          });
          return { thHeight: Math.round(thRange.getBoundingClientRect().height), rows };
        })()`);

          assert.ok(cells.thHeight <= 26, `Project header wrapped (${cells.thHeight}px)`);
          for (const [i, row] of cells.rows.entries()) {
            assert.equal(row.text, '🧱 Bricks', `row ${i} project cell`);
            assert.equal(row.whiteSpace, 'nowrap', `row ${i} does not wrap`);
          }

          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on Gap review');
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
