// @ts-check
// F-164-T82 (owner 2026-12-05 on Your turn: "can be cards like tasks, dependency arrows if needed"): the Waiting group
// is drawn by 🧱 Bricks' bx-work-graph with a line from each step it waits on to the waiting card; a step it waits on
// outside the group shows dimmed for its line; no checkbox or ⋯ on a card; the graph's words in the page's language;
// a group that waits on nothing (Blocked here) stays a grid of cards. In Chrome (run `npm run build` first), Italian
// and English, axe clean, no sideways scroll at 390 px. Neutral invented data.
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

for (const [language, words] of /** @type {const} */ ([
  ['en', { graph: 'Graph', tab: 'Your turn', now: 'Ready for you (' }],
  ['it', { graph: 'Grafo', tab: 'Il tuo turno', now: 'Pronto per te (' }],
])) {
  test(`Your turn: Waiting drawn with its dependency lines (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-turn-lines-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-turn-lines-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, extra = {}) => ({
      id,
      repo: 'alpha',
      stepId: id.split(':')[1],
      parent: 'F-001',
      kind: 'step',
      title: `Invented step ${id}`,
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 2,
      dependsOn: [],
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step('alpha:F-001-T01', { ownerKind: 'decision', ownerHours: 1, title: 'Choose the paint colour' }),
        step('alpha:F-001-T04', {
          ownerKind: 'procedure',
          ownerHours: 0.5,
          state: 'locked',
          dependsOn: ['alpha:F-001-T01'],
          title: 'Paint the hall',
        }),
        step('alpha:F-001-T05', {
          ownerKind: 'procedure',
          ownerHours: 0.5,
          state: 'locked',
          dependsOn: ['alpha:F-001-T04'],
          title: 'Hang the lamp',
        }),
        step('alpha:F-001-T07', { ownerKind: 'decision', ownerHours: 1, state: 'blocked', title: 'Pick a supplier' }),
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    });
    const token = 'q'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        const todoTab = `document.querySelector('[data-testid="li-tab-todo"]')`;
        await until(`!!${todoTab}`, 30000);
        // The page's language arrives after the first render: wait for it.
        await until(`${todoTab}.textContent.includes(${JSON.stringify(words.tab)})`, 10000);
        await evaluate(`${todoTab}.click()`);
        await until(`!!document.querySelector('[data-testid="wg-turn-waiting"]')`, 10000);
        await evaluate(`document.querySelector('[data-testid="wg-turn-waiting"] summary').click()`);
        const g = `document.querySelector('[data-testid="wg-turn-waiting"] bx-work-graph')`;
        await until(`!!${g}?.querySelector('.bx-wg-node')`, 10000);
        // The cards: the step it waits on first (dimmed), then the waiting steps; a line per dependency.
        assert.deepEqual(
          await evaluate(
            `[...${g}.querySelectorAll('.bx-wg-node')].map((n) => [n.dataset.nodeId, n.dataset.highlight ?? null])`,
          ),
          [
            ['alpha:F-001-T01', 'dim'],
            ['alpha:F-001-T04', null],
            ['alpha:F-001-T05', null],
          ],
        );
        assert.deepEqual(
          await evaluate(`[...new Set([...${g}.querySelectorAll('[data-line]')].map((l) => l.dataset.line))].sort()`),
          ['alpha:F-001-T01->alpha:F-001-T04', 'alpha:F-001-T04->alpha:F-001-T05'],
        );
        // The same card text as the grid: project, ID, title, kind; no checkbox and no ⋯ on a card.
        assert.match(
          await evaluate(`${g}.querySelector('[data-node-id="alpha:F-001-T04"]').textContent.replace(/\\s+/g, ' ')`),
          /Alpha F-001-T04 .*Paint the hall/,
        );
        assert.equal(await evaluate(`${g}.querySelectorAll('.bx-wg-check, .bx-wg-more').length`), 0);
        // B-296-T01: as the Steps tab's cards, the area's colour on the card's leading edge (the Blocked row of the
        // same area shows the same colour) and the area named on its last line.
        const edge = (sel) =>
          `(() => { const s = getComputedStyle(${sel}); return [s.borderInlineStartWidth, s.borderInlineStartColor]; })()`;
        await evaluate(`document.querySelector('[data-testid="wg-turn-blocked"] summary').click()`);
        const rowEdge = await evaluate(
          edge(`document.querySelector('[data-testid="wg-turn-blocked"] [data-testid="wg-list-row"]')`),
        );
        assert.deepEqual(await evaluate(edge(`${g}.querySelector('[data-node-id="alpha:F-001-T04"] .wg-tc')`)), [
          '4px',
          rowEdge[1],
        ]);
        assert.match(
          await evaluate(`${g}.querySelector('[data-node-id="alpha:F-001-T04"] .wg-tc-muted').textContent`),
          /core/,
        );
        await evaluate(`document.querySelector('[data-testid="wg-turn-blocked"] summary').click()`);
        // B-296-T03: the group the owner can act on now is "Ready for you", not a third "Now".
        assert.ok(
          (
            await evaluate(`document.querySelector('[data-testid="wg-turn-now"] summary').textContent.trim()`)
          ).startsWith(words.now),
        );
        assert.equal(
          await evaluate(`${g}.querySelector('[data-testid="bx-wg-view-draw"]').textContent.trim()`),
          words.graph,
        );
        // Blocked waits on nothing: a grid of cards, no graph.
        await evaluate(`document.querySelector('[data-testid="wg-turn-blocked"] summary').click()`);
        assert.equal(
          await evaluate(`!!document.querySelector('[data-testid="wg-turn-blocked"] bx-work-graph')`),
          false,
        );
        assert.equal(
          await evaluate(
            `document.querySelectorAll('[data-testid="wg-turn-blocked"] [data-testid="wg-list-row"]').length`,
          ),
          1,
        );
        // A card opens the task panel.
        await evaluate(`${g}.querySelector('[data-node-id="alpha:F-001-T05"] .bx-wg-title').click()`);
        await until(`!!document.querySelector('[data-testid="wg-detail"]')`, 10000);
        await evaluate(`document.querySelector('[data-testid="wg-panel-close"]')?.click()`);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on Your turn with lines');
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
      rmSync(home, { recursive: true, force: true });
    }
  });
}
