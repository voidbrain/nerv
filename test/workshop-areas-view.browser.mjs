// @ts-check
// Areas panel view-aware counts: when Your turn or a search subsets the view, each area shows how many steps are here
// in the current view alongside its total open count. Neutral invented data; EN and IT; axe clean.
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

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, hereWord] of /** @type {const} */ ([
  ['en', 'here'],
  ['it', 'qui'],
])) {
  test(
    `Areas panel shows view-aware counts on Your turn and during search (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-areas-view-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-areas-view-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (id, area, extra = {}) => ({
        id,
        repo: 'alpha',
        stepId: id.split(':')[1],
        parent: id.split(':')[1].slice(0, 5),
        kind: 'step',
        title: `Invented step ${id}`,
        state: 'available',
        areas: [area],
        area,
        remainingHours: 2,
        dependsOn: [],
        ...extra,
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          step('alpha:F-001-T01', 'core', { ownerKind: 'decision', ownerHours: 1, title: 'Decide garden lamp' }),
          step('alpha:F-001-T02', 'core', { title: 'Wire garden lamp' }),
          step('alpha:F-002-T01', 'other', { title: 'Paint fence' }),
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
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
              title: 'Garden core',
              known: true,
              done: 4,
              open: 10,
              hoursLeft: 20,
            },
            {
              rank: 2,
              ref: 'alpha:other',
              repo: 'alpha',
              id: 'other',
              title: 'Fence work',
              known: true,
              done: 1,
              open: 5,
              hoursLeft: 10,
            },
          ],
        }),
        liveIndexSearch: (q) => ({
          state: 'ready',
          hits: q.includes('lamp')
            ? [
                {
                  kind: 'step',
                  ref: 'alpha:F-001-T01',
                  repo: 'alpha',
                  title: 'Decide garden lamp',
                  area: 'core',
                  state: 'available',
                  hours: 1,
                },
              ]
            : [],
        }),
      });
      const token = 'a'.repeat(32);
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
          await until(`!!document.querySelector('bx-button.area[data-area="alpha:core"]')`, 30000);

          const coreText = () =>
            evaluate(
              `document.querySelector('bx-button.area[data-area="alpha:core"]').textContent.replace(/\\s+/g, ' ').trim()`,
            );
          const otherText = () =>
            evaluate(
              `document.querySelector('bx-button.area[data-area="alpha:other"]').textContent.replace(/\\s+/g, ' ').trim()`,
            );

          // Unfiltered Steps view does not show a redundant "here" count.
          assert.doesNotMatch(await coreText(), new RegExp(`\\b${hereWord}\\b`));

          // Switch to Your turn: alpha:core has 1 owner step (1 here), alpha:other has 0 (0 here).
          await evaluate(`document.querySelector('[data-testid="li-tab-todo"]').click()`);
          await until(`!!document.querySelector('[data-testid="wg-turn-now"]')`, 10000);
          assert.match(await coreText(), new RegExp(`1 ${hereWord}`));
          assert.match(await otherText(), new RegExp(`0 ${hereWord}`));

          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on Your turn with view-aware area counts');

          // Switch back to Steps and search for "lamp": alpha:core shows 1 here, alpha:other is filtered out.
          await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').click()`);
          await until(`!!document.querySelector('[data-testid="li-search"] input')`, 10000);
          await evaluate(`(() => {
          const input = document.querySelector('[data-testid="li-search"] input');
          input.value = 'lamp';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
          await until(`!document.querySelector('bx-button.area[data-area="alpha:other"]')`, 10000);
          assert.match(await coreText(), new RegExp(`1 ${hereWord}`));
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
