// @ts-check
// F-164-T41: Move earlier / Move later on the cards of Graph, Kanban, List and Tree (none on the Treemap), and Pin to
// Now in the task panel: each saves the positions draft in NERV at once (the Arrange lane's draft), the card numbers
// follow at once, and a Workshop bar shows the draft with Commit positions, which waits on the Orange card. In Chrome
// (run `npm run build` first), Italian and English names, axe clean, no sideways scroll at 390 px. Neutral invented
// data with the fake coordinator.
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
  ['en', { later: 'Move later F-001-T01', pin: 'Pin to Now', unpin: 'Unpin' }],
  ['it', { later: 'Sposta dopo F-001-T01', pin: 'Fissa in Ora', unpin: 'Togli da Ora' }],
])) {
  test(`move buttons on the cards and Pin to Now draft the positions (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-move-web-'));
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
      nodes: [step('alpha:F-001-T01', 'core'), step('alpha:F-001-T02', 'core'), step('alpha:F-002-T01', 'docs')],
      edges: [],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexPositions: () => showPositionsFromOrigin({ checkout: fake.checkout }),
      proposePositions: (input) =>
        proposePositionsFromOrigin({ checkout: fake.checkout, ...parsePositionsRequest(input) }),
      act: (action) => {
        const sortieId = store.ledger.openSortie('owner', action.request.slice(0, 500), 'trusted');
        return store.runAction(sortieId, { tool: action.tool, args: action.args, stage: action.stage ?? 'production' });
      },
    });
    const token = 'm'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const draft = `fetch('/api/live-index/positions/draft', { headers: { authorization: 'Bearer ${token}' } }).then((r) => r.json()).then((d) => d.draft?.request.positions ?? null)`;
    const rank = (id) => `document.querySelector('${card(id)} .wg-rank')?.textContent.trim()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await evaluate(click('[data-testid="li-tab-graph"]'));
        await evaluate(click('[data-testid="wg-view-graph"]'));
        await until(`!!document.querySelector('${card('alpha:F-001-T01')} .wg-rank')`, 30000);
        assert.deepEqual(
          [await evaluate(rank('alpha:F-001-T01')), await evaluate(rank('alpha:F-001-T02'))],
          ['1', '2'],
        );
        // Graph: Move later swaps the step with the next one in its area; the numbers follow at once; the bar shows it.
        const later = `document.querySelector('[data-testid="wg-move-later"] button[aria-label=${JSON.stringify(words.later)}]')`;
        await until(`!!${later}`, 10000);
        await evaluate(`${later}.click()`);
        await until(`${rank('alpha:F-001-T01')} === '2'`, 10000);
        assert.equal(await evaluate(rank('alpha:F-001-T02')), '1');
        await until(`!!document.querySelector('[data-testid="wg-pos-bar-commit"] button')`, 10000);
        await until(
          `${draft}.then((p) => p?.areas['alpha:core']?.join() === 'alpha:F-001-T02,alpha:F-001-T01')`,
          10000,
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the Graph with move buttons and a draft');
        // Kanban: left and right; Treemap: none; Tree: on each open row.
        await evaluate(click('[data-testid="wg-layout-matrix"] button'));
        await until(
          `document.querySelector('[data-testid="wg-move-earlier"] path')?.getAttribute('d') === 'M15 6l-6 6 6 6'`,
          10000,
        );
        await evaluate(click('[data-testid="wg-layout-treemap"] button'));
        await until(`!document.querySelector('[data-testid="wg-move"]')`, 10000);
        await evaluate(click('[data-testid="wg-view-tree"] button'));
        // F-197-T01: the Tree is folded by default; its open rows show the steps.
        await until(
          `(() => { document.querySelector('.wg-tree-toggle[aria-expanded="false"]')?.click(); return document.querySelectorAll('.wg-tree [data-testid="wg-move"]').length > 0; })()`,
          10000,
        );
        // Pin to Now from the task panel; it then reads Unpin.
        await evaluate(click('[data-testid="wg-view-graph"] button'));
        await until(`!!document.querySelector('${card('alpha:F-002-T01')}')`, 10000);
        await evaluate(click(card('alpha:F-002-T01')));
        await until(`!!document.querySelector('[data-testid="wg-pin"]')`, 10000);
        assert.equal(await evaluate(`document.querySelector('[data-testid="wg-pin"]').textContent.trim()`), words.pin);
        await evaluate(click('[data-testid="wg-pin"]'));
        await until(
          `document.querySelector('[data-testid="wg-pin"]').textContent.trim() === ${JSON.stringify(words.unpin)}`,
          10000,
        );
        await until(`${draft}.then((p) => p?.now.join() === 'alpha:F-002-T01')`, 10000);
        await until(`${rank('alpha:F-002-T01')} === '1'`, 10000);
        await evaluate(click('[data-testid="wg-panel-close"]'));
        // Commit positions waits on the owner's Orange card.
        await evaluate(click('[data-testid="wg-pos-bar-commit"] button'));
        // The bar hides Commit while it saves, before the card exists: wait for the card itself.
        for (let i = 0; i < 300 && !store.ledger.pendingApprovals().length; i++)
          await new Promise((done) => setTimeout(done, 100));
        assert.equal(store.ledger.pendingApprovals().length, 1, 'the commit waits on an approval card');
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
