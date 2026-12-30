// @ts-check
// F-164-T65: the Workshop's Now lane, in Chrome (run `npm run build` first): hovering or focusing an item lights its
// card as hovering the card does; a click or Enter opens its task panel and Escape returns focus to the item; a step
// with evidence that it is being worked on (here an open PR) shows a Running marker naming its source. Italian and
// English; axe clean; phone width. Neutral invented data.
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

for (const [language, running] of /** @type {const} */ ([
  ['en', 'Running'],
  ['it', 'In corso'],
])) {
  test(
    `the Now lane lights and opens its steps and says what runs on them (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-now-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-now-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (id, placement, extra = {}) => ({
        id,
        repo: id.split(':')[0],
        stepId: id.split(':')[1],
        parent: id.split(':')[1].slice(0, 5),
        kind: 'step',
        title: `Invented step ${id}`,
        state: 'available',
        status: 'planned',
        areas: ['core'],
        area: 'core',
        remainingHours: 2,
        dependsOn: [],
        placement,
        ...extra,
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          step('alpha:F-001-T01', 1, { pinned: true, prs: [{ number: 7, state: 'open', ci: null }] }),
          step('alpha:F-001-T02', 2, { pinned: true }),
          step('alpha:F-001-T03', 3),
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      });
      const token = 'n'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const items = `[...document.querySelectorAll('[data-testid="wg-now"] [data-testid="wg-now-item"]')]`;
      const lit = (id) => `!!document.querySelector('.wg-node.lineage[data-node-id="${id}"]')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`${items}.length === 2 && !!document.querySelector('[data-testid="wg-stage"]')`, 30000);

          // The running marker names its source; the step without evidence has none.
          const texts = await evaluate(`${items}.map((r) => r.textContent.replace(/\\s+/g, ' ').trim())`);
          assert.ok(texts[0].includes(running) && texts[0].includes('PR #7'), texts[0]);
          assert.ok(!texts[1].includes(running), texts[1]);

          // Hover and focus light the card, as hovering the card does.
          await evaluate(`${items}[1].closest('bx-step-card').dispatchEvent(new MouseEvent('mouseenter'))`);
          await until(lit('alpha:F-001-T02'), 5000);
          await evaluate(`${items}[1].closest('bx-step-card').dispatchEvent(new MouseEvent('mouseleave'))`);
          await until(`!${lit('alpha:F-001-T02')}`, 5000);
          await evaluate(`${items}[1].focus()`);
          await until(lit('alpha:F-001-T02'), 5000);

          // A click opens the task panel; Escape closes it and focus returns to the item.
          await evaluate(`${items}[1].click()`);
          await until(
            `document.querySelector('[data-testid="wg-detail"]')?.textContent.includes('alpha:F-001-T02')`,
            5000,
          );
          await evaluate(
            `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
          );
          await until(`!document.querySelector('[data-testid="wg-detail"]')`, 5000);
          await until(`document.activeElement === ${items}[1]`, 5000);

          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-areas-panel')), { violations: [], undecided: [] }, 'axe');
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
          });
          await until(`document.documentElement.scrollWidth <= window.innerWidth + 1`, 10000);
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
