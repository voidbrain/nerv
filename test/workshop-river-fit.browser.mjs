// @ts-check
// Owner 2026-12-13 (~10:00) on the live River: "day-week.. menu does nothing and is pushed down when ↕ Now button
// appears. it wasted space even in normal position. river starts almost mid page. river bottom is not at page bottom.
// [...] resized windows and resized again: nothing visible." One test per defect, each committed failing first:
// B-351 the Zoom regroups the pool at every level; B-352 the Zoom (and the Now button) sit on the River's one toolbar
// row; B-353 the queue heads start right under that row; B-354 the river's scroll area ends at the view's bottom, never
// past the river; B-355 after resizing the window the river is drawn again at its full height. Italian and English, axe
// clean. In Chrome (run `npm run build` first) on one fixed clock. Neutral invented data.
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
import { pinClock } from './fixtures/clock.mjs';

const CLOCK = pinClock();

const id = (n) => `F-00${n > 4 ? 2 : 1}-T${String(n).padStart(2, '0')}`;
const step = (n, over = {}) => ({
  id: `alpha:${id(n)}`,
  repo: 'alpha',
  stepId: id(n),
  parent: n > 4 ? 'F-002' : 'F-001',
  kind: 'step',
  title: `Invented step ${n}`,
  status: 'planned',
  state: 'available',
  areas: ['core'],
  area: 'core',
  agentHours: 1,
  remainingHours: 1,
  dependsOn: [],
  placement: n,
  source: { file: `docs/work/tasks/${id(n)}.json`, url: null },
  ...over,
});
// The live index's shape: four agent steps in the batches, then owner checks over the coming weeks, each with an agent
// step after it; two trains landed an hour ago in the past.
const owner = (n) =>
  step(n, {
    title: `Invented owner check ${n}`,
    ownerKind: 'check',
    ownerHours: 2,
    agentHours: 0,
    remainingHours: 2,
    ...(n > 5 ? { state: 'locked', agentReady: false, dependsOn: [`alpha:${id(n - 2)}`] } : {}),
  });
const after = (n) => step(n, { state: 'locked', agentReady: false, dependsOn: [`alpha:${id(n - 1)}`] });

/**
 * Serves the River on the live-shaped index and runs `work` on it, opened at 1440 × 900.
 * @param {'en' | 'it'} language
 * @param {(t: { page: any, evaluate: (e: string) => Promise<any>, until: (e: string, ms?: number) => Promise<void>, errors: unknown[] }) => Promise<void>} work
 */
async function onRiver(language, work) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-river-fit-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-river-fit-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: [
      ...[1, 2, 3, 4].map((n) => step(n)),
      ...Array.from({ length: 40 }, (_, i) => (i % 2 ? after(5 + i) : owner(5 + i))),
    ],
    edges: [],
    repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
  });
  const store = new Store(':memory:', undefined, { home });
  const mergedAt = new Date(Date.now() - 3600_000).toISOString();
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    landingZone: async () => ({
      state: 'ready',
      prs: [],
      trains: [99, 100].map((n) => ({
        repo: 'alpha',
        number: n,
        members: [n * 2, n * 2 + 1],
        checks: 'passed',
        failed: [],
        landed: true,
        mergedAt,
        startedAt: null,
        prs: [n * 2, n * 2 + 1].map((number) => ({ number, title: null, checks: 'passed', merged: true })),
      })),
    }),
  });
  const token = 'z'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
      await page('Emulation.setDeviceMetricsOverride', {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`document.documentElement.lang === '${language}'`, 30000);
      await until(`!!document.querySelector('[data-testid="wg-view-river"] button')`, 30000);
      await evaluate(`document.querySelector('[data-testid="wg-view-river"] button').click()`);
      // F-181-T33: the pool opens as the mock's flow; these cases read its grouped list, a click away.
      await until(`!!document.querySelector('[data-testid="wg-river"] bx-river .bx-rv-views')`, 15000);
      await evaluate(`document.querySelectorAll('[data-testid="wg-river"] bx-river .bx-rv-views button')[1].click()`);
      await until(`!!document.querySelector('[data-testid="wg-river"] bx-river .bx-rv-pool .bx-rv-pool-label')`, 15000);
      await settle(evaluate);
      await work({ page, evaluate, until, errors });
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })), {
        violations: [],
        undecided: [],
      });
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
}

/** Two frames and a pause: the resize observers and the river's measures have run. */
async function settle(/** @type {(e: string) => Promise<any>} */ evaluate) {
  await evaluate(
    `new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 400))))`,
  );
}

const box = (sel) =>
  `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, height: b.height }; })()`;
const RIVER = '[data-testid="wg-river"]';
const AREA = `${RIVER} bx-river .bx-rv-scroll`;
// The Zoom select: the River toolbar's (B-352), in the panel head since F-181-T35.
const ZOOM = `document.querySelector('[data-testid="rv-zoom"] select')`;
const HEADS = `[...document.querySelectorAll('${RIVER} bx-river .bx-rv-pool .bx-rv-pool-label')].map((h) => h.textContent.trim().replace(/\\s+/g, ' '))`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`B-351: every Zoom level regroups the river's pool (${language})`, { timeout: 180000 }, async () => {
    await onRiver(language, async ({ evaluate, until }) => {
      /** @type {Record<string, string[]>} */
      const heads = {};
      for (const level of ['day', 'week', 'month', '3m', '6m', 'all']) {
        await evaluate(
          `(() => { const s = ${ZOOM}; s.value = '${level}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
        );
        await until(`${ZOOM}.value === '${level}'`, 5000);
        await settle(evaluate);
        heads[level] = await evaluate(HEADS);
      }
      const seen = Object.values(heads).map((h) => JSON.stringify(h));
      assert.equal(new Set(seen).size, seen.length, `each level groups the pool its own way: ${JSON.stringify(heads)}`);
      const week = language === 'it' ? /settimana dal/ : /week of/;
      assert.ok(
        heads.week.some((h) => week.test(h)),
        `Week groups by week: ${JSON.stringify(heads.week)}`,
      );
      assert.ok(
        heads.month.some((h) => /(Dec|dic) 2026/.test(h)),
        `Month groups by month: ${JSON.stringify(heads.month)}`,
      );
      assert.equal(heads.all.length <= 2, true, `All is one group (and later): ${JSON.stringify(heads.all)}`);
    });
  });

  test(
    `B-352, B-353: the Zoom and the Now button share the toolbar row, the queue heads under the now line (${language})`,
    {
      timeout: 180000,
    },
    async () => {
      await onRiver(language, async ({ evaluate, until }) => {
        const tools = await evaluate(box(`[data-testid="rv-tools"]`));
        const find = await evaluate(box(`[data-testid="rv-search"]`));
        const zoom = await evaluate(
          `(() => { const b = ${ZOOM}.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; })()`,
        );
        assert.ok(
          Math.abs((zoom.top + zoom.bottom) / 2 - (find.top + find.bottom) / 2) < 8,
          `the Zoom on the Find row: ${JSON.stringify({ zoom, find })}`,
        );
        assert.ok(await evaluate(`!!${ZOOM}.closest('[data-testid="rv-tools"]')`), 'the Zoom is in the River toolbar');
        // B-353: the toolbar is one row of 32 px controls; 🧱 Bricks 0.32.0 (F-033-T21, the mock) draws the queue heads
        // right under the now line.
        const heads = await evaluate(box(`${RIVER} bx-river .bx-rv-head`));
        const nowLine = await evaluate(box(`${RIVER} bx-river .bx-rv-now`));
        assert.ok(tools.height <= 48, `one toolbar row: ${JSON.stringify(tools)}`);
        assert.ok(
          heads.top >= nowLine.bottom - 1 && heads.top - nowLine.bottom <= 24,
          `the queue heads under the now line: ${JSON.stringify({ nowLine, heads })}`,
        );
        const area = await evaluate(box(AREA));
        // The now line scrolled away: the Now button is on the same row, nothing moves down.
        await evaluate(`document.querySelector('${AREA}').scrollTop = 100000`);
        await until(`!!document.querySelector('[data-testid="rv-now"]')`, 5000);
        await settle(evaluate);
        const now = await evaluate(box(`[data-testid="rv-now"]`));
        assert.ok(
          Math.abs((now.top + now.bottom) / 2 - (find.top + find.bottom) / 2) < 8,
          `the Now button on the Find row: ${JSON.stringify({ now, find })}`,
        );
        const wider = await evaluate(box(`[data-testid="rv-tools"]`));
        assert.deepEqual([wider.top, wider.height], [tools.top, tools.height], 'the toolbar keeps its row');
        assert.equal((await evaluate(box(AREA))).top, area.top, 'the river keeps its place');
        // F-181-T35 (the mock): Now stays on the row and brings the now line back into view.
        await evaluate(`document.querySelector('[data-testid="rv-now"]').click()`);
        await until(
          `(() => { const a = document.querySelector('${AREA}').getBoundingClientRect(), n = document.querySelector('${RIVER} bx-river .bx-rv-now').getBoundingClientRect(); return n.top >= a.top && n.bottom <= a.bottom; })()`,
          5000,
        );
      });
    },
  );

  test(
    `B-354, B-355: the river ends at the view's bottom, and again after the window is resized (${language})`,
    {
      timeout: 180000,
    },
    async () => {
      await onRiver(language, async ({ page, evaluate }) => {
        const fits = async (/** @type {string} */ when) => {
          const view = await evaluate(box('[data-testid="wg-river"]'));
          const river = await evaluate(box(`${RIVER} bx-river`));
          const area = await evaluate(box(AREA));
          // B-354: the scroll area fills the river to its bottom (the river fills the row to the view's), never past it.
          assert.ok(
            area.bottom <= river.bottom + 1,
            `${when}: the area ends inside the river: ${JSON.stringify({ area, river })}`,
          );
          assert.ok(
            river.bottom - area.bottom <= 4,
            `${when}: the area reaches the river's bottom: ${JSON.stringify({ area, river })}`,
          );
          assert.ok(
            view.bottom - river.bottom <= 4,
            `${when}: the river reaches the view's bottom: ${JSON.stringify({ view, river })}`,
          );
          return area;
        };
        const first = await fits('opened');
        // B-355: a phone width, a medium one, then back: the river is drawn again at its full height.
        for (const [width, height] of [
          [600, 700],
          [1440, 700],
          [800, 900],
          [1440, 900],
        ]) {
          await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          await settle(evaluate);
        }
        const again = await fits('resized');
        assert.ok(Math.abs(again.height - first.height) <= 2, `the same height: ${JSON.stringify({ first, again })}`);
        assert.ok(
          (await evaluate(`document.querySelectorAll('${RIVER} bx-river bx-batch-band[data-queued]').length`)) > 0 &&
            (await evaluate(
              `(() => { const a = document.querySelector('${AREA}').getBoundingClientRect(); const b = document.querySelector('${RIVER} bx-river bx-batch-band[data-queued]').getBoundingClientRect(); return b.top < a.bottom; })()`,
            )),
          'the queued batch is drawn inside the area, not cut off under the first group',
        );
      });
    },
  );
}
