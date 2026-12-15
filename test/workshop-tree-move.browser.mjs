// @ts-check
// F-197-T02 (owner 2026-12-11: "tree view, i can reorder steps but not parent items?"): in the Tree, an area row's
// Move earlier / later changes the solution's area order, a record row's moves its open steps as one block inside their
// area, and a project row does not move and says so on hover; dragging a record row onto another does the same as the
// buttons. Every move goes through the positions draft (one reorder PR behind the approval card). In Chrome (run
// `npm run build` first), Italian and English, axe. Neutral invented data with the fake coordinator.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { parsePositionsRequest } from '../src/workshop-positions.ts';
import { proposePositionsFromOrigin, showPositionsFromOrigin } from '../src/solution-order-job.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { makeFakeCoordinator, writeSolutionHome } from './fixtures/solution-order.ts';

const click = (sel) => `document.querySelector(${JSON.stringify(sel)})?.click()`;
const WORDS = {
  en: { earlier: 'Move earlier', later: 'Move later', project: 'A project follows its areas' },
  it: { earlier: 'Sposta prima', later: 'Sposta dopo', project: 'Un progetto segue le sue aree' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `Tree: area and record rows move, by buttons and drag; a project row says why not (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-tree-move-web-'));
      const fake = makeFakeCoordinator();
      const home = writeSolutionHome(fake.root, fake.checkout);
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (id, area) => ({
        id,
        repo: 'alpha',
        parent: id.slice(6, 11),
        stepId: id.slice(6),
        kind: 'step',
        state: 'available',
        areas: [area],
        area,
        dependsOn: [],
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          step('alpha:F-001-T01', 'core'),
          step('alpha:F-001-T02', 'core'),
          step('alpha:F-003-T01', 'core'),
          step('alpha:F-002-T01', 'docs'),
        ],
        edges: [],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexPositions: () => showPositionsFromOrigin({ checkout: fake.checkout }),
        proposePositions: (input) =>
          proposePositionsFromOrigin({ checkout: fake.checkout, ...parsePositionsRequest(input) }),
      });
      const token = 't'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const draft = `fetch('/api/live-index/positions/draft', { headers: { authorization: 'Bearer ${token}' } }).then((r) => r.json()).then((d) => d.draft?.request ?? null)`;
      const rows = (level) =>
        `[...document.querySelectorAll('.wg-tree [data-testid="wg-tree-group"][data-key^="${level}:"]')].map((b) => b.dataset.key).join()`;
      const moveButton = (key, which) =>
        `document.querySelector('[data-testid="wg-tree-move"][data-key="${key}"] [data-testid="wg-move-${which}"] button')`;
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
          await until(`!!document.querySelector('[data-testid="wg-view-tree"] button')`, 30000);
          await evaluate(click('[data-testid="wg-view-tree"] button'));
          await until(`!!document.querySelector('[data-testid="wg-tree-group"][data-key="p:alpha"]')`, 30000);
          // A project row does not move: no move buttons, and its hover says why.
          const project = `document.querySelector('[data-testid="wg-tree-group"][data-key="p:alpha"]')`;
          assert.ok(
            (await evaluate(`${project}.title`)).startsWith(w.project),
            'the project row says why it does not move',
          );
          assert.equal(
            await evaluate(`!!document.querySelector('[data-testid="wg-tree-move"][data-key="p:alpha"]')`),
            false,
          );
          await evaluate(`${project}.click()`);
          await until(`${rows('a')} === 'a:alpha:core,a:alpha:docs'`, 10000);
          // An area row's Move earlier changes the solution's area order; the tree follows at once.
          assert.equal(
            await evaluate(`${moveButton('a:alpha:docs', 'earlier')}.getAttribute('aria-label')`),
            `${w.earlier} docs`,
          );
          await evaluate(`${moveButton('a:alpha:docs', 'earlier')}.click()`);
          await until(`${rows('a')} === 'a:alpha:docs,a:alpha:core'`, 10000);
          await until(
            `${draft}.then((d) => (d?.areaOrder ?? []).filter((r) => r.startsWith('alpha:')).join() === 'alpha:docs,alpha:core')`,
            10000,
          );
          // A record row's Move later moves its open steps as one block inside their area.
          await evaluate(click('[data-testid="wg-tree-group"][data-key="a:alpha:core"]'));
          await until(`${rows('r')} === 'r:alpha:core:F-001,r:alpha:core:F-003'`, 10000);
          await evaluate(`${moveButton('r:alpha:core:F-001', 'later')}.click()`);
          await until(`${rows('r')} === 'r:alpha:core:F-003,r:alpha:core:F-001'`, 10000);
          await until(
            `${draft}.then((d) => d?.positions.areas['alpha:core']?.join() === 'alpha:F-003-T01,alpha:F-001-T01,alpha:F-001-T02')`,
            10000,
          );
          // Bricks' icon button is soft-disabled: aria-disabled, so it stays focusable.
          assert.equal(
            await evaluate(`${moveButton('r:alpha:core:F-001', 'later')}.getAttribute('aria-disabled')`),
            'true',
            'last record',
          );
          // Dragging a record row onto the one above moves it there, as the buttons do.
          await evaluate(`(() => {
          const row = (k) => document.querySelector('[data-testid="wg-tree-group"][data-key="' + k + '"]').closest('li');
          const from = row('r:alpha:core:F-001'), to = row('r:alpha:core:F-003');
          const data = new DataTransfer();
          from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: data }));
          to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
          to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
          from.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: data }));
        })()`);
          await until(`${rows('r')} === 'r:alpha:core:F-001,r:alpha:core:F-003'`, 10000);
          await until(
            `${draft}.then((d) => d?.positions.areas['alpha:core']?.join() === 'alpha:F-001-T01,alpha:F-001-T02,alpha:F-003-T01')`,
            10000,
          );
          await until(`!!document.querySelector('[data-testid="wg-pos-bar-commit"] button')`, 10000);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), { violations: [], undecided: [] }, 'axe');
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        rmSync(root, { recursive: true, force: true });
        rmSync(fake.root, { recursive: true, force: true });
      }
    },
  );
}
