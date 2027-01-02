// @ts-check
// B-243: a Summary card whose index read failed says why and has a Try again button that reads it again; the cards
// then load. In Chrome (run `npm run build` first), Italian and English, axe clean. Neutral invented data.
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

// The charts' SVG text axe cannot decide is measured in test/work-graph.browser.mjs (F-149-T01).
const CHART_SVG = 'measured by textContrast against the chart background';
const AXE = axeRun('nerv-live-index-card', {
  'bx-donut-chart svg': CHART_SVG,
  'bx-stacked-bar-chart svg': CHART_SVG,
  'bx-sunburst-chart svg': CHART_SVG,
});
const BUSY = 'MCP server 127.0.0.1:1 did not answer in time.';

for (const [language, again] of /** @type {const} */ ([
  ['en', 'Try again'],
  ['it', 'Riprova'],
])) {
  test(`a failed Summary card says why and Try again loads it (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-retry-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-retry-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        {
          id: 'alpha:F-001-T01',
          repo: 'alpha',
          stepId: 'F-001-T01',
          parent: 'F-001',
          kind: 'step',
          title: 'Invented step',
          state: 'available',
          areas: [],
          remainingHours: 1,
          dependsOn: [],
        },
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    // Each read fails the first time, as when the index is busy, and answers the next.
    const reads = { merged: 0, health: 0, gaps: 0 };
    const failFirst = (key, ready) => () => (reads[key]++ ? ready : { state: 'failed', reason: BUSY });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexMerged: failFirst('merged', {
        state: 'ready',
        weeks: ['2026-11-23', '2026-11-30'],
        repos: [{ repo: 'alpha', values: [2, 3] }],
      }),
      liveIndexHealth: failFirst('health', {
        state: 'ready',
        projects: [
          {
            repo: 'alpha',
            harnessVersion: '11.1.0',
            bricksVersion: null,
            latestBricks: null,
            lastAudit: null,
            reviews: [],
          },
        ],
        solution: [],
      }),
      liveIndexGaps: failFirst('gaps', { state: 'ready', gaps: [] }),
    });
    const token = 'r'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const buttons = `[...document.querySelectorAll('[data-testid="li-summary-retry"]')]`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-summary"]')`, 30000);
        await new Promise((done) => setTimeout(done, 500));
        await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
        await until(`${buttons}.length === 3`, 10000);
        assert.ok(
          await evaluate(`${buttons}.every((b) => b.textContent.trim() === ${JSON.stringify(again)})`),
          'each failed card has Try again in its language',
        );
        assert.ok(
          await evaluate(
            `document.querySelector('[data-testid="li-summary"]').textContent.includes(${JSON.stringify(BUSY)})`,
          ),
          'the card says why',
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe');
        await evaluate(`${buttons}.forEach((b) => b.querySelector('button').click())`);
        await until(`${buttons}.length === 0`, 10000);
        await until(`!!document.querySelector('[data-testid="li-summary-projects"]')`, 10000);
        assert.deepEqual(reads, { merged: 2, health: 2, gaps: 2 }, 'each card read again once');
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
