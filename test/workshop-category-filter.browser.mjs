// @ts-check
// F-164-T60 (owner 2026-12-04: "a toggle to filter out human decisions / procedures"; "one or multiple?": multiple):
// beside Show done, a toggle chip per category hides its steps from the Graph, Kanban and List layouts, any number at
// once (none on shows every category); Hide owner steps hides the owner's categories in one click; the choice is kept
// on this device. Italian and English; axe clean; phone width. In Chrome (run `npm run build` first). Neutral data.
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
  en: { owner: 'Hide owner steps', docs: 'Hide: Docs' },
  it: { owner: 'Nascondi i passi del proprietario', docs: 'Nascondi: Documentazione' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `category chips and Hide owner steps hide steps in every layout, kept on the device (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-catfilter-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-catfilter-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const node = (n, category, dependsOn = []) => ({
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
        dependsOn,
        source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [node(1, 'code'), node(2, 'owner-check', ['F-001-T01']), node(3, 'docs', ['F-001-T02'])],
        edges: [
          { from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false },
          { from: 'alpha:F-001-T02', to: 'alpha:F-001-T03', crossRepo: false },
        ],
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
      const cards = `[...document.querySelectorAll('.wg-node:not(.wg-list-row) .wg-node-id')].map((e) => e.textContent.trim()).sort()`;
      const ids = (/** @type {number[]} */ ns) => ns.map((n) => `F-001-T0${n}`);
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
          await evaluate(`${q('[data-testid="wg-view-graph"] button')}.click()`);
          await until(`${cards}.length === 3`, 10000);
          const owner = q('[data-testid="wg-hide-owner"] button');
          const docs = q('[data-testid="wg-cat-hide-docs"] button');
          // The page draws before its language has arrived.
          await until(`${owner}.getAttribute('aria-label') === ${JSON.stringify(w.owner)}`, 10000);
          assert.equal(await evaluate(`${docs}.getAttribute('aria-label')`), w.docs);
          // Hide owner steps: the owner check goes, in every layout.
          await evaluate(`${owner}.click()`);
          assert.equal(await evaluate(`${owner}.getAttribute('aria-checked')`), 'true');
          assert.equal(
            await evaluate(`${q('[data-testid="wg-cat-hide-owner-check"] button')}.getAttribute('aria-pressed')`),
            'true',
          );
          for (const view of ['wg-view-graph', 'wg-layout-matrix', 'wg-layout-list']) {
            await evaluate(`${q(`[data-testid="${view}"] button`)}.click()`);
            await until(`${cards}.length === 2`, 10000);
            assert.deepEqual(await evaluate(cards), ids([1, 3]), view);
          }
          // Several chips at once: Docs goes too.
          await evaluate(`${docs}.click()`);
          await until(`${cards}.length === 1`, 10000);
          assert.deepEqual(await evaluate(cards), ids([1]));
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-work-graph')), { violations: [], undecided: [] }, 'axe');
          // Kept on this device: a reload keeps both hidden.
          await page('Page.reload', {});
          await until(`!!${q('[data-testid="wg-cat-hide-docs"] button')} && ${cards}.length === 1`, 30000);
          assert.equal(await evaluate(`${docs}.getAttribute('aria-pressed')`), 'true');
          // Off again: every category shows.
          await evaluate(`${docs}.click()`);
          await evaluate(`${owner}.click()`);
          await until(`${cards}.length === 3`, 10000);
          assert.equal(await evaluate(`${owner}.getAttribute('aria-checked')`), 'false');
          // The phone check on the Graph (the List's row states are measured in workshop-list-layout.browser.mjs).
          await evaluate(`${q('[data-testid="wg-view-graph"] button')}.click()`);
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
          });
          await until(`document.documentElement.scrollWidth <= 391`, 10000);
          await evaluate(AXE_SOURCE);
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
