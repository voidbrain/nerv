// @ts-check
// F-164-T48 sitting 2 (owner "a1", 2026-12-12): the Graph view's situation tree is drawn by Bricks' bx-work-graph,
// not NERV's own stage: its cards in queue order carry NERV's body (rank, step ID, hours, title), a step in an open PR
// has Bricks' waiting mark with NERV's words, the dependency and order lines are Bricks' lines and follow the line
// switches, a right click asks for NERV's card menu, an open card has Bricks' move buttons and the title opens the task
// panel. In Chrome (run `npm run build` first), Italian and English, axe clean. Neutral invented data.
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

const AXE = axeRun('nerv-work-graph');
const GRAPH = 'nerv-work-graph bx-work-graph[data-testid="wg-bx-graph"]';
const card = (id) => `document.querySelector('${GRAPH} .bx-wg-node[data-node-id="${id}"]')`;

for (const [language, words] of /** @type {const} */ ([
  ['en', { waiting: 'In PR #4', later: 'Move later alpha:F-001-T01', menu: 'Select' }],
  ['it', { waiting: 'In PR #4', later: 'Sposta dopo alpha:F-001-T01', menu: 'Seleziona' }],
])) {
  test(
    `the Graph view draws its situation tree with Bricks' work graph (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-bxgraph-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-bxgraph-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (id, extra = {}) => ({
        id,
        repo: 'alpha',
        stepId: id.split(':')[1],
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${id.split(':')[1]}`,
        state: 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: 2,
        dependsOn: [],
        source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
        ...extra,
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          step('alpha:F-001-T01'),
          step('alpha:F-001-T02', { state: 'locked', dependsOn: ['alpha:F-001-T01'] }),
          step('alpha:F-001-T03', { prs: [{ number: 4, state: 'open', ci: 'pending' }] }),
          step('alpha:F-001-T04'),
        ],
        edges: [{ from: 'alpha:F-001-T01', to: 'alpha:F-001-T02' }],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        workshopViews: () => ({ showDone: false, expanded: true }),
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
          await until(`document.querySelectorAll('${GRAPH} .bx-wg-node[data-node-id]').length === 4`, 30000);
          assert.equal(await evaluate(`!!document.querySelector('nerv-work-graph [data-testid="wg-stage"]')`), false);

          // NERV's body inside Bricks' card: the rank, the step ID, the hours and the title.
          assert.equal(await evaluate(`${card('alpha:F-001-T01')}.querySelector('.wg-rank').textContent.trim()`), '1');
          assert.equal(
            await evaluate(`${card('alpha:F-001-T01')}.querySelector('.wg-node-id').textContent`),
            'F-001-T01',
          );
          assert.match(
            await evaluate(`${card('alpha:F-001-T01')}.querySelector('.wg-node-title').textContent`),
            /Invented step F-001-T01/,
          );

          // The waiting mark: Bricks' stripes with NERV's words.
          assert.equal(
            await evaluate(`${card('alpha:F-001-T03')}.querySelector('.bx-sc[data-waiting]') !== null`),
            true,
          );
          assert.equal(
            await evaluate(`${card('alpha:F-001-T03')}.querySelector('.bx-sc-waiting').textContent.trim()`),
            words.waiting,
          );

          // Bricks' lines: one dependency, three order lines; the switches drop them.
          const lines = (kind) => `document.querySelectorAll('${GRAPH} [data-edge-kind="${kind}"]').length`;
          await until(`${lines('dependency')} === 1 && ${lines('flow')} === 3`, 5000);
          await evaluate(`document.querySelector('[data-testid="wg-lines-deps"] button').click()`);
          await until(`${lines('dependency')} === 0 && ${lines('flow')} === 3`, 5000);
          await evaluate(`document.querySelector('[data-testid="wg-lines-deps"] button').click()`);
          await until(`${lines('dependency')} === 1`, 5000);

          // Move buttons on open cards, in the page's language.
          assert.equal(
            await evaluate(
              `${card('alpha:F-001-T01')}.querySelector('[data-testid="bx-wg-move-later"] button').getAttribute('aria-label')`,
            ),
            words.later,
          );

          // A right click asks for NERV's card menu.
          await evaluate(
            `${card('alpha:F-001-T01')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))`,
          );
          await until(`!!document.querySelector('[role="menu"] [role="menuitem"]')`, 5000);
          assert.equal(
            await evaluate(`document.querySelector('[role="menu"] [role="menuitem"]').textContent.trim()`),
            words.menu,
          );
          await evaluate(
            `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
          );
          await until(`!document.querySelector('[role="menu"]')`, 5000);

          // The title opens the task panel.
          await evaluate(`${card('alpha:F-001-T02')}.querySelector('.bx-wg-title').click()`);
          await until(`!!document.querySelector('[data-testid="wg-detail"]')`, 5000);

          await evaluate(AXE_SOURCE);
          const axe = await evaluate(AXE);
          assert.deepEqual(axe.violations, [], JSON.stringify(axe.violations));
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        server.close();
        store.close();
        rmSync(root, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
}
