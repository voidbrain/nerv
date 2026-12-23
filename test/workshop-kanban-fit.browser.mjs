// @ts-check
// F-164-T73 (owner 2026-12-05): "i would not scroll if possible": at 1440 px with the side column open, every Kanban
// column fits without a horizontal scroll. In Chrome (run `npm run build` first). Neutral invented data.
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

for (const language of /** @type {const} */ (['en', 'it']))
  test(
    `Kanban fits the window at 1440 px with the side column open: no sideways scroll; a fold button's tip is whole (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-kanban-fit-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-kanban-fit-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const ids = Array.from({ length: 10 }, (_, i) => `alpha:F-001-T${String(i + 1).padStart(2, '0')}`);
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: ids.map((id) => ({
          id,
          repo: 'alpha',
          stepId: id.split(':')[1],
          parent: 'F-001',
          kind: 'step',
          title: id.endsWith('T01')
            ? 'Invented step whose title is as long as a typical one, about eighty characters'
            : `Invented step ${id}`,
          state: 'available',
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          dependsOn: [],
          source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
        })),
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        workshopViews: () => ({ showDone: false, expanded: true }),
      });
      const token = 'c'.repeat(32);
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
          await until(`document.querySelectorAll('nerv-work-graph .wg-node[data-node-id]').length === 10`, 30000);
          await evaluate(`document.querySelector('[data-testid="wg-layout-matrix"] button').click()`);
          await until(`!!document.querySelector('[data-testid="wg-matrix-cols"]')`, 10000);
          await evaluate(
            `(() => { const s = document.querySelector('[data-testid="wg-matrix-cols"]'); s.value = 'kanban'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
          );
          await until(`document.querySelectorAll('[data-testid="wg-head-col"]').length === 5`, 10000);
          const fit = await evaluate(
            `(() => { const w = document.querySelector('[data-testid="wg-svg-wrap"]'); return { scroll: w.scrollWidth, client: w.clientWidth, page: document.documentElement.scrollWidth, view: document.documentElement.clientWidth }; })()`,
          );
          assert.ok(fit.scroll <= fit.client, `every Kanban column fits: ${JSON.stringify(fit)}`);
          assert.ok(fit.page <= fit.view, `the page does not scroll sideways: ${JSON.stringify(fit)}`);

          // B-316: the tip under a column's fold button is above what the column draws below its head: its cards, and the
          // dashed card of a folded column.
          await until(`document.documentElement.lang === '${language}'`, 10000);
          const hover = async (/** @type {string} */ key) => {
            const fold = `document.querySelector('[data-testid="wg-head-col"][data-key="${key}"] [data-testid="wg-fold"]')`;
            const at = await evaluate(
              `(() => { const b = ${fold}.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`,
            );
            await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
            await page('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
            const tip = `${fold}.querySelector('.bx-icon-button-tip')`;
            await until(`${tip}.getBoundingClientRect().height > 0`, 5000);
            return evaluate(
              `(() => { const tip = ${tip}; const b = tip.getBoundingClientRect(); tip.style.pointerEvents = 'auto';
              const covered = [0.1, 0.5, 0.9].filter((f) => !tip.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height * f)));
              tip.style.pointerEvents = ''; return covered; })()`,
            );
          };
          const columns = await evaluate(
            `[...document.querySelectorAll('[data-testid="wg-head-col"]')].map((h) => h.dataset.key)`,
          );
          for (const key of columns) assert.deepEqual(await hover(key), [], `${key}, open: its tip is whole`);
          for (const key of columns) {
            await evaluate(
              `document.querySelector('[data-testid="wg-head-col"][data-key="${key}"] [data-testid="wg-fold"] button').click()`,
            );
            // An empty column draws no dashed card.
            await until(`!!document.querySelector('[data-testid="wg-head-col"][data-key="${key}"].folded')`, 10000);
            assert.deepEqual(await hover(key), [], `${key}, folded: its tip is whole`);
          }
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-work-graph')), { violations: [], undecided: [] }, 'axe');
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
