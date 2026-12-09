// @ts-check
// F-164-T04: Select mode puts a checkbox on each open card; the picks are numbered 1..n in the order picked, and
// Prioritise these saves a positions draft with the picks first in Now, each after its unfinished prerequisites (named
// as added), so the card numbers follow at once. In Chrome (run `npm run build` first), Italian and English names, axe
// clean, no sideways scroll at 390 px. Neutral invented data with the fake coordinator.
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
const card = (id) => `[data-node-id="${id}"]`;

for (const [language, words] of /** @type {const} */ ([
  ['en', { mode: 'Select', pick: 'Select', added: 'Prerequisites added: F-001-T01' }],
  ['it', { mode: 'Seleziona', pick: 'Seleziona', added: 'Aggiunti i prerequisiti: F-001-T01' }],
])) {
  test(`Select mode picks steps and Prioritise these puts them first (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-prioritise-web-'));
    const fake = makeFakeCoordinator();
    const home = writeSolutionHome(fake.root, fake.checkout);
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, area, dependsOn = [], state = 'available') => ({
      id,
      repo: 'alpha',
      parent: id.slice(6, 11),
      stepId: id.slice(6),
      kind: 'step',
      state,
      areas: [area],
      area,
      dependsOn,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step('alpha:F-001-T01', 'core'),
        step('alpha:F-001-T02', 'core', ['alpha:F-001-T01'], 'locked'),
        step('alpha:F-002-T01', 'docs'),
      ],
      edges: [{ from: 'alpha:F-001-T01', to: 'alpha:F-001-T02' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexPositions: () => showPositionsFromOrigin({ checkout: fake.checkout }),
      proposePositions: (input) =>
        proposePositionsFromOrigin({ checkout: fake.checkout, ...parsePositionsRequest(input) }),
    });
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const draft = `fetch('/api/live-index/positions/draft', { headers: { authorization: 'Bearer ${token}' } }).then((r) => r.json()).then((d) => d.draft?.request.positions ?? null)`;
    const rank = (id) => `document.querySelector('${card(id)} .wg-rank')?.textContent.trim()`;
    const box = (stepId) =>
      `document.querySelector('[data-testid="wg-pick"] input[aria-label=${JSON.stringify(words.pick + ' ' + stepId)}]')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await evaluate(click('[data-testid="li-tab-graph"]'));
        await evaluate(click('[data-testid="wg-view-graph"]'));
        await until(`!!document.querySelector('${card('alpha:F-002-T01')} .wg-rank')`, 30000);
        assert.equal(await evaluate(rank('alpha:F-002-T01')), '3');
        // Select mode: a checkbox on each open card, named by its step.
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-pick-mode"]').textContent.trim()`),
          words.mode,
        );
        await evaluate(click('[data-testid="wg-pick-mode"]'));
        await until(`!!${box('F-002-T01')}`, 10000);
        assert.equal(await evaluate(`document.querySelectorAll('[data-testid="wg-pick"]').length`), 3);
        // Picked in this order: F-002-T01, then F-001-T02 (which needs F-001-T01).
        await evaluate(`${box('F-002-T01')}.click()`);
        await evaluate(`${box('F-001-T02')}.click()`);
        await until(
          `[...document.querySelectorAll('[data-testid="wg-pick-n"]')].map((n) => n.textContent.trim()).sort().join() === '1,2'`,
          10000,
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe in Select mode with two picks');
        await evaluate(click('[data-testid="wg-prioritise"]'));
        await until(`${draft}.then((p) => p?.now.join() === 'alpha:F-002-T01,alpha:F-001-T01,alpha:F-001-T02')`, 10000);
        await until(`${rank('alpha:F-002-T01')} === '1'`, 10000);
        assert.deepEqual(
          [await evaluate(rank('alpha:F-001-T01')), await evaluate(rank('alpha:F-001-T02'))],
          ['2', '3'],
          'a prerequisite comes before the step that needs it',
        );
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-pick-added"]')?.textContent.trim()`),
          words.added,
        );
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe after Prioritise these');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`innerWidth === 390`, 10000);
        assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, 'no sideways scroll');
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
  });
}
