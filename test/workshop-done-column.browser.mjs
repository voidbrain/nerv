// @ts-check
// B-231: with Show done off, the Done column of the Kanban says how many done steps it hides and offers Show done in
// place, in Italian and English. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = { en: { hidden: '8 hidden', show: 'Show done' }, it: { hidden: '8 nascosti', show: 'Mostra fatti' } };

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Done column says how many done steps it hides and offers Show done (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-done-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-done-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (n, state) => ({
        id: `alpha:F-001-T${String(n).padStart(2, '0')}`,
        repo: 'alpha',
        stepId: `F-001-T${String(n).padStart(2, '0')}`,
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status: state === 'done' ? 'closed' : 'planned',
        state,
        areas: ['core'],
        area: 'core',
        remainingHours: state === 'done' ? 0 : 1,
        dependsOn: [],
        source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [step(1, 'available'), ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => step(n, 'done'))],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      });
      const token = 'd'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const click = (sel) => `document.querySelector('${sel}').click()`;
      const doneHead = `[...document.querySelectorAll('[data-testid="wg-head-col"]')].at(-1)`;
      const doneCards = `document.querySelectorAll('.wg-node[data-node-id^="alpha:F-001-T"]').length`;
      const w = WORDS[language];
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
          await evaluate(click('[data-testid="li-tab-graph"]'));
          await until(`!!document.querySelector('[data-testid="wg-layout-matrix"] button')`, 30000);
          await evaluate(click('[data-testid="wg-layout-matrix"] button'));
          await until(`!!document.querySelector('[data-testid="wg-matrix-cols"]')`, 10000);
          await evaluate(
            `(() => { const s = document.querySelector('[data-testid="wg-matrix-cols"]'); s.value = 'state'; s.dispatchEvent(new Event('change')); })()`,
          );
          await until(`${doneCards} === 1`, 10000);
          await until(`(${doneHead}?.textContent ?? '').includes(${JSON.stringify(w.hidden)})`, 10000);
          const show = `${doneHead}.querySelector('[data-testid="wg-done-show"]')`;
          assert.equal(await evaluate(`${show}?.textContent.trim()`), w.show, 'Show done in place');
          await evaluate(AXE_SOURCE);
          // B-221: axe reads the hours line's own ⏱ icon span as covering it; textContrast measures the line instead.
          assert.deepEqual(
            await evaluate(axeRun('nerv-live-index-card', { '.wg-node-meta': 'measured with textContrast below' })),
            { violations: [], undecided: [] },
            'axe',
          );
          assert.deepEqual(await evaluate(textContrast('nerv-live-index-card .wg-node')), [], 'card text contrast');
          await evaluate(`${show}.click()`);
          await until(`${doneCards} === 9`, 10000);
          assert.ok(!(await evaluate(`${doneHead}.textContent`)).includes(w.hidden), 'nothing hidden once shown');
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
