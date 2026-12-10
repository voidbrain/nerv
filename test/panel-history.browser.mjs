// @ts-check
// F-189-T01: Back and Forward in the Workshop's task panel: opening a step from inside the panel (Depends on) adds an
// entry; Back and Forward move like a browser and are disabled at either end; closing the panel clears the history.
// Italian and English; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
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

const WORDS = { en: 'Back: the step shown before', it: 'Indietro: il passo mostrato prima' };
const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
const card = (id) => `document.querySelector('.wg-node[data-node-id="${id}"]')`;
const title = `${q('#wg-panel-title')}?.textContent.trim()`;
const disabled = (id) => `${q(`[data-testid="wg-panel-${id}"]`)}.disabled`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the task panel's Back and Forward move through the steps it showed (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-panel-history-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-panel-history-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (n, dependsOn) => ({
        id: `alpha:F-001-T0${n}`,
        repo: 'alpha',
        stepId: `F-001-T0${n}`,
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status: 'planned',
        state: n === 1 ? 'available' : 'locked',
        areas: ['core'],
        area: 'core',
        remainingHours: 1,
        dependsOn,
        source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [step(1, []), step(2, ['alpha:F-001-T01']), step(3, ['alpha:F-001-T02'])],
        edges: [
          { from: 'alpha:F-001-T01', to: 'alpha:F-001-T02' },
          { from: 'alpha:F-001-T02', to: 'alpha:F-001-T03' },
        ],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 'b'.repeat(32);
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
          await until(`!!${card('alpha:F-001-T03')}`, 30000);
          await evaluate(`${card('alpha:F-001-T03')}.click()`);
          await until(`${title} === 'Invented step 3'`, 10000);
          assert.deepEqual([await evaluate(disabled('back')), await evaluate(disabled('forward'))], [true, true]);
          assert.equal(
            await evaluate(`${q('[data-testid="wg-panel-back"]')}.getAttribute('aria-label')`),
            WORDS[language],
          );

          // Two steps opened from inside the panel, then Back twice, Forward once.
          await evaluate(`${q('[data-testid="wg-dep"]')}.click()`);
          await until(`${title} === 'Invented step 2'`, 10000);
          await evaluate(`${q('[data-testid="wg-dep"]')}.click()`);
          await until(`${title} === 'Invented step 1'`, 10000);
          await evaluate(`${q('[data-testid="wg-panel-back"]')}.click()`);
          await until(`${title} === 'Invented step 2'`, 10000);
          assert.deepEqual([await evaluate(disabled('back')), await evaluate(disabled('forward'))], [false, false]);
          await evaluate(`${q('[data-testid="wg-panel-back"]')}.click()`);
          await until(`${title} === 'Invented step 3'`, 10000);
          assert.equal(await evaluate(disabled('back')), true, 'disabled at the start');
          await evaluate(`${q('[data-testid="wg-panel-forward"]')}.click()`);
          await until(`${title} === 'Invented step 2'`, 10000);

          await evaluate(AXE_SOURCE);
          const ax = await evaluate(axeRun('[data-testid="wg-detail-head"]'));
          assert.deepEqual(ax.violations, [], 'axe');

          // Closing the panel clears the history.
          await evaluate(`${q('[data-testid="wg-panel-close"]')}.click()`);
          await until(`!${q('#wg-panel-title')}`, 10000);
          await evaluate(`${card('alpha:F-001-T01')}.click()`);
          await until(`${title} === 'Invented step 1'`, 10000);
          assert.deepEqual([await evaluate(disabled('back')), await evaluate(disabled('forward'))], [true, true]);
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
