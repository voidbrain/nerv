// @ts-check
// F-164-T13: in Select mode, Shift-click on a card's checkbox picks the range from the last picked step in queue
// order; the bar shows the count and the hours; Change selected moves every picked step to a new queue in one
// positions draft, and a state change is refused with its reason. In Chrome (run `npm run build` first), Italian and
// English, axe clean, no sideways scroll at 320 px. Neutral invented data with the fake coordinator.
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

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };
const click = (sel) => `document.querySelector(${JSON.stringify(sel)})?.click()`;

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      pick: 'Select',
      totals: '3 selected · 6 h',
      newQueue: 'Add to new queue',
      state: 'Change state',
      refused: 'State does not change in bulk',
    },
  ],
  [
    'it',
    {
      pick: 'Seleziona',
      totals: '3 selezionati · 6 h',
      newQueue: 'Aggiungi a una nuova coda',
      state: 'Cambia stato',
      refused: 'Lo stato non si cambia in blocco',
    },
  ],
])) {
  test(
    `Shift-click picks a range and Change selected moves it to one queue (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-bulk-select-web-'));
      const fake = makeFakeCoordinator();
      const home = writeSolutionHome(fake.root, fake.checkout);
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (n) => ({
        id: `alpha:F-001-T0${n}`,
        repo: 'alpha',
        parent: 'F-001',
        stepId: `F-001-T0${n}`,
        kind: 'step',
        title: `Invented step ${n}`,
        state: 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: n,
        dependsOn: [],
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [step(1), step(2), step(3), step(4)],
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
      const token = 'b'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const draft = `fetch('/api/live-index/positions/draft', { headers: { authorization: 'Bearer ${token}' } }).then((r) => r.json()).then((d) => d.draft?.request.positions ?? null)`;
      const box = (stepId) =>
        `document.querySelector('[data-testid="wg-pick"] input[aria-label=${JSON.stringify(words.pick + ' ' + stepId)}]')`;
      const menuItem = (label) =>
        `[...document.querySelectorAll('[data-testid="wg-bulk-menu"] [role="menuitem"]')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
      const totals = `document.querySelector('[data-testid="wg-pick-totals"]')?.textContent.trim()`;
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
          await evaluate(click('[data-testid="wg-view-graph"]'));
          await until(`!!document.querySelector('[data-node-id="alpha:F-001-T04"] .wg-rank')`, 30000);
          await evaluate(click('[data-testid="wg-pick-mode"]'));
          await until(`!!${box('F-001-T03')}`, 10000);
          // A plain click on step 1, then Shift-click on step 3: steps 1, 2 and 3 are picked, in queue order.
          await evaluate(`${box('F-001-T01')}.click()`);
          await evaluate(
            `${box('F-001-T03')}.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }))`,
          );
          await until(`document.querySelectorAll('[data-testid="wg-pick-n"]').length === 3`, 10000);
          assert.equal(await evaluate(`${box('F-001-T02')}.checked`), true, 'the step between is picked');
          assert.equal(await evaluate(`${box('F-001-T04')}.checked`), false, 'the step after is not');
          // Shift-click on a step the range keeps picked: its box stays checked.
          await evaluate(
            `${box('F-001-T01')}.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }))`,
          );
          await new Promise((done) => setTimeout(done, 200));
          assert.equal(await evaluate(`${box('F-001-T01')}.checked`), true, 'a step still picked shows checked');
          assert.equal(await evaluate(`document.querySelectorAll('[data-testid="wg-pick-n"]').length`), 3);
          assert.ok(String(await evaluate(totals)).startsWith(words.totals), String(await evaluate(totals)));
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with a range picked');
          // A state change is refused with its reason; nothing is drafted.
          // F-178-T21: bx-menu says on its button that it opens a menu, and whether it is open.
          const bulkSays = `['aria-haspopup', 'aria-expanded'].map((a) => document.querySelector('[data-testid="wg-bulk"]').getAttribute(a)).join()`;
          await until(`${bulkSays} === 'menu,false'`, 5000);
          await evaluate(click('[data-testid="wg-bulk"]'));
          await until(`!!${menuItem(words.state)}`, 10000);
          await until(`${bulkSays} === 'menu,true'`, 5000);
          await evaluate(`${menuItem(words.state)}.click()`);
          await until(
            `document.querySelector('[data-testid="wg-bulk-refused"]')?.textContent.includes(${JSON.stringify(words.refused)})`,
            10000,
          );
          assert.equal(await evaluate(draft), null, 'a refused change drafts nothing');
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the refusal shown');
          // Add to new queue: the three picked steps go into one queue in one draft.
          await evaluate(click('[data-testid="wg-bulk"]'));
          await until(`!!${menuItem(words.newQueue)}`, 10000);
          await evaluate(`${menuItem(words.newQueue)}.click()`);
          await until(
            `${draft}.then((p) => JSON.stringify(p?.queues) === JSON.stringify([['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-001-T03']]))`,
            10000,
          );
          await until(`document.querySelectorAll('[data-testid="wg-pick-n"]').length === 0`, 10000);
          await page('Emulation.setDeviceMetricsOverride', {
            width: 320,
            height: 800,
            deviceScaleFactor: 2,
            mobile: true,
          });
          await until(`innerWidth === 320`, 10000);
          assert.equal(
            await evaluate(`document.documentElement.scrollWidth <= innerWidth`),
            true,
            'no sideways scroll',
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
        rmSync(fake.root, { recursive: true, force: true });
      }
    },
  );
}
