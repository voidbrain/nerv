// @ts-check
// F-198-T02 (owner 2026-12-09: macro-areas "not used in sunburst"): with the charts' Macro-areas choice the sunburst
// starts from the macro-areas and goes macro-area › project › area › record, its title saying so; Open and All (the
// history) still apply. In Chrome (run `npm run build` first), Italian and English, axe clean. Neutral invented data.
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
  en: { tab: 'Summary', macro: 'UI & Bricks', title: 'Open work by macro-area, project, area and record' },
  it: { tab: 'Riepilogo', macro: 'UI & Bricks', title: 'Lavoro aperto per macro-area, progetto, area e scheda' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the sunburst starts from the macro-areas: macro-area › project › area › record (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-sunburst-macro-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-sunburst-macro-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const node = (n, area) => ({
        id: `alpha:F-001-T0${n}`,
        repo: 'alpha',
        stepId: `F-001-T0${n}`,
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status: 'planned',
        state: 'available',
        areas: [area],
        area,
        macroArea: 'ui-bricks',
        placement: n,
        remainingHours: 2,
        dependsOn: [],
        source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [node(1, 'core'), node(2, 'core')],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({
          state: 'ready',
          problems: [],
          areas: [
            {
              rank: 1,
              ref: 'alpha:core',
              repo: 'alpha',
              id: 'core',
              title: 'Invented core',
              known: true,
              done: 0,
              implemented: 0,
              open: 2,
              hoursLeft: 4,
            },
          ],
        }),
      });
      const token = 's'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const arcs = `[...document.querySelectorAll('bx-sunburst-chart g.bx-chart-datum')].map((g) => g.getAttribute('aria-label').split(':')[0])`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(
            `document.querySelector('[data-testid="li-tab-summary"]')?.textContent.trim() === ${JSON.stringify(w.tab)}`,
            30000,
          );
          await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
          await until(`!!document.querySelector('[data-testid="li-breakdown"] input[value="area"]')`, 15000);
          await evaluate(`document.querySelector('[data-testid="li-breakdown"] input[value="area"]').click()`);
          await until(`${arcs}.includes(${JSON.stringify(w.macro)})`, 10000);
          assert.deepEqual((await evaluate(arcs)).sort(), [
            w.macro,
            `${w.macro} › Alpha`,
            `${w.macro} › Alpha › Invented core`,
            `${w.macro} › Alpha › Invented core › F-001`,
          ]);
          assert.equal(
            await evaluate(`document.querySelector('bx-sunburst-chart [id^="bx-sunburst-title"]')?.textContent.trim()`),
            w.title,
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(
              axeRun('[data-testid="li-charts"]', {
                // The Summary tab draws every chart: the same accepted SVG text as test/workshop-summary.browser.mjs.
                'bx-donut-chart svg': 'measured by textContrast in test/work-graph.browser.mjs',
                'bx-stacked-bar-chart svg': 'measured by textContrast in test/work-graph.browser.mjs',
                'bx-sunburst-chart svg': 'measured by textContrast in test/work-graph.browser.mjs',
              }),
            ),
            { violations: [], undecided: [] },
            'axe',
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
