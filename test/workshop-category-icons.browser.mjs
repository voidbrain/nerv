// @ts-check
// F-164-T22 (owner feedback 2026-12-03): each step shows a small icon for its category (code, docs, research,
// evaluation, owner-check, night-run, purchase, hardware; 🧱 Bricks' icon set) on the Graph, Kanban and List cards and
// the Tree rows, with the category's name as its accessible name and tooltip, and a legend names each icon on screen.
// Italian and English; axe clean; phone width. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: { code: 'Code', docs: 'Docs' },
  it: { code: 'Codice', docs: 'Documentazione' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `each card and tree row shows its category's icon, named, with a legend (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-category-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-category-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const node = (n, category) => ({
        id: `alpha:F-001-T0${n}`,
        repo: 'alpha',
        stepId: `F-001-T0${n}`,
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status: 'planned',
        state: 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: 1,
        agentHours: 1,
        category,
        dependsOn: [],
        source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [node(1, 'code'), node(2, 'docs'), node(3, null)],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 's'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      /** Each card or row's category icon: [step ID, accessible name, tooltip]. */
      const icons = (/** @type {string} */ row) =>
        `[...document.querySelectorAll(${JSON.stringify(row)})].map((r) => { const i = r.querySelector('[data-testid="wg-cat"]'); return [r.querySelector('.wg-node-id').textContent.trim(), i?.querySelector('[role="img"]')?.getAttribute('aria-label') ?? null, i?.getAttribute('title') ?? null]; })`;
      const expected = (/** @type {(n: number) => string} */ id) => [
        [id(1), w.code, w.code],
        [id(2), w.docs, w.docs],
        [id(3), null, null],
      ];
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="wg-view-graph"] button')}`, 30000);
          // The one view picker: Graph (the situation tree), Kanban and List.
          for (const view of ['wg-view-graph', 'wg-layout-matrix', 'wg-layout-list']) {
            await evaluate(`${q(`[data-testid="${view}"] button`)}.click()`);
            await until(`document.querySelectorAll('.wg-node-box .wg-node, .wg-node').length >= 3`, 10000);
            assert.deepEqual(
              (await evaluate(icons('.wg-node:not(.wg-list-row)'))).sort(),
              expected((n) => `F-001-T0${n}`),
              view,
            );
          }
          await evaluate(`${q('[data-testid="wg-view-tree"] button')}.click()`);
          // The Tree lists the rows it opens with; each shows its category's icon. F-197-T01 (requirement changed: the
          // Tree starts folded): open folded rows until step rows show.
          await until(
            `(() => { document.querySelector('.wg-tree-group[aria-expanded="false"]')?.click(); return document.querySelectorAll('.wg-tree-card').length >= 1; })()`,
            10000,
          );
          const treeRows = /** @type {string[][]} */ (await evaluate(icons('.wg-tree-card')));
          assert.deepEqual(
            treeRows.sort(),
            expected((n) => `alpha:F-001-T0${n}`).filter((e) => treeRows.some((r) => r[0] === e[0])),
            'tree',
          );
          assert.equal(treeRows[0]?.[1], w.code, 'the first row carries its icon');
          // The legend names each category on screen.
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('[data-testid="wg-cat-legend"] [data-testid="wg-cat-legend-item"]')].map((e) => e.textContent.trim())`,
            ),
            [w.code, w.docs],
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-work-graph')), { violations: [], undecided: [] }, 'axe');
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
          });
          await until(`document.documentElement.scrollWidth <= 391`, 10000);
          assert.deepEqual(
            await evaluate(axeRun('nerv-work-graph')),
            { violations: [], undecided: [] },
            'axe on the phone',
          );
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
