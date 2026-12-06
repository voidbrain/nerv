// @ts-check
// F-164-T46: a clicked card keeps its lines lit (kept focus, as 🧱 Bricks' bx-work-graph does since bricks:F-017-T09)
// while the panel is open and the view scrolls; hovering another card shows that card's lines only while hovered, then
// the clicked card's return; Escape, Close or a click on empty space ends it. In Chrome (run `npm run build` first),
// Italian and English, axe clean. Neutral invented data.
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

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `a clicked card keeps its lines lit until Escape, Close or a click on empty space (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-kept-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-kept-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (id, dependsOn = []) => ({
        id,
        repo: 'alpha',
        stepId: id.split(':')[1],
        parent: id.split(':')[1].slice(0, 5),
        kind: 'step',
        title: `Invented step ${id}`,
        state: dependsOn.length ? 'locked' : 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: 2,
        dependsOn,
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          step('alpha:F-001-T01'),
          step('alpha:F-001-T02', ['alpha:F-001-T01']),
          step('alpha:F-001-T03', ['alpha:F-001-T02']),
          step('alpha:F-002-T01'),
        ],
        edges: [
          { from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false },
          { from: 'alpha:F-001-T02', to: 'alpha:F-001-T03', crossRepo: false },
        ],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      });
      const token = 'f'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const card = (id) => `document.querySelector('.wg-node[data-node-id="${id}"]')`;
      const lit = `(${card('alpha:F-001-T01')}.classList.contains('needs') && ${card('alpha:F-001-T03')}.classList.contains('waits'))`;
      const unlit = `(!document.querySelector('[data-testid="wg-stage"]').dataset.highlight)`;
      const panel = `document.querySelector('[data-testid="wg-detail"]')`;
      // The panel closes and focus goes back to the card, which lights as any focused card does until the pointer
      // leaves it; the kept focus itself is gone.
      const gone = async () => {
        await until(`!${panel}`, 5000);
        await evaluate(`${card('alpha:F-001-T02')}.dispatchEvent(new MouseEvent('mouseleave'))`);
        await until(unlit, 5000);
      };
      const keep = async () => {
        await evaluate(`${card('alpha:F-001-T02')}.click()`);
        await until(`!!${panel}`, 5000);
        await evaluate(`${card('alpha:F-001-T02')}.dispatchEvent(new MouseEvent('mouseleave'))`);
      };
      /** @type {(expression: string) => Promise<any>} */
      let evaluate = async () => undefined;
      /** @type {(expression: string, timeoutMs?: number) => Promise<void>} */
      let until = async () => undefined;
      try {
        await browser(async (b) => {
          ({ evaluate, until } = b);
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await b.page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="wg-view-graph"] button')`, 30000);
          await evaluate(`document.querySelector('[data-testid="wg-view-graph"] button').click()`);
          await until(`!!${card('alpha:F-001-T02')}`, 10000);

          // A click keeps the card's lines lit after the pointer leaves, and while the view scrolls.
          await keep();
          await until(lit, 5000);
          await evaluate(`document.querySelector('[data-testid="wg-svg-wrap"]').scrollBy(0, 40)`);
          await new Promise((done) => setTimeout(done, 200));
          assert.ok(await evaluate(lit), 'kept while scrolling');
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), { violations: [], undecided: [] }, 'axe');

          // Hovering another card shows its lines only while hovered; then the clicked card's return.
          await evaluate(`${card('alpha:F-002-T01')}.dispatchEvent(new MouseEvent('mouseenter'))`);
          await until(`!${card('alpha:F-001-T01')}.classList.contains('needs')`, 5000);
          await evaluate(`${card('alpha:F-002-T01')}.dispatchEvent(new MouseEvent('mouseleave'))`);
          await until(lit, 5000);

          // Escape in the panel ends it.
          await evaluate(`${panel}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
          await gone();

          // Close ends it.
          await keep();
          await until(lit, 5000);
          await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);
          await gone();

          // A click on empty space ends it.
          await keep();
          await until(lit, 5000);
          await evaluate(`document.querySelector('[data-testid="wg-stage"]').click()`);
          await gone();
          assert.deepEqual(b.errors, [], 'no page errors');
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
