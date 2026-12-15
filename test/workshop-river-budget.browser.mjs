// @ts-check
// B-346-T01 (owner 2026-12-12: "river quite slow to open compared to other pages"): on an invented index the size and
// shape of the live one (2833 steps, 11 projects, 58 areas, about 2250 dependencies, 724 open), the River is ready (its
// first batch drawn and the page idle: no long task for half a second) within three times the Timeline's time plus 50 ms,
// the median of three switches from the Backlog each. Batch 45 measured the River at about three times the Timeline on
// 🧱 Bricks 0.27.0, half of it bx-river's line routing, which Bricks 0.28.0 (B-049) replaced; on 2026-12-12 the same
// index measured within this budget on both releases (docs/work/records/B-346.md), so this guards the budget rather
// than failing first. Timing only, so English alone. In Chrome (run `npm run build` first).
// Owner 2026-12-14 ("b and a", over B-346's profile): the budget is three times the Timeline plus 50 ms, from twice; the River
// measured 2.2 to 2.9 times the Timeline on main and on #1632 alike, half of it one forced layout in bx-river.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { databasePath } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

/** The live index's shape with invented content: a seeded generator, so every run draws the same index. */
const index = () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const repos = Array.from({ length: 11 }, (_, i) => ({ id: `repo${i}`, emoji: null, label: `Repo ${i}` }));
  const statuses = /** @type {const} */ ([
    ['closed', 1736],
    ['implemented', 334],
    ['planned', 711],
    ['ready', 13],
    ['verified', 39],
  ]).flatMap(([s, n]) => Array(n).fill(s));
  const nodes = statuses.map((status, i) => {
    const stepId = `F-${String(100 + Math.floor(i / 6)).padStart(3, '0')}-T${String((i % 6) + 1).padStart(2, '0')}`;
    const open = status === 'planned' || status === 'ready';
    const area = `area${Math.floor(rnd() * 58)}`;
    return {
      id: `${repos[i % 11].id}:${stepId}`,
      repo: repos[i % 11].id,
      stepId,
      parent: stepId.slice(0, 5),
      kind: 'step',
      title: `Invented step ${i}`,
      status,
      state: open ? 'available' : 'done',
      areas: [area],
      area,
      remainingHours: open ? 1 + Math.floor(rnd() * 3) : 0,
      /** @type {string[]} */ dependsOn: [],
      placement: i,
      source: { file: `docs/work/tasks/${stepId}.json`, url: null },
    };
  });
  const edges = [];
  for (let k = 0; k < 2257; k++) {
    const a = Math.floor(rnd() * nodes.length);
    const b = Math.floor(rnd() * a);
    if (a === b) continue;
    nodes[a].dependsOn.push(nodes[b].id);
    if (nodes[b].state !== 'done' && nodes[a].state !== 'done') nodes[a].state = 'locked';
    edges.push({ from: nodes[b].id, to: nodes[a].id, kind: 'dependency' });
  }
  return { version: 1, nodes, edges, repos };
};

const MARK = {
  timeline: '[data-testid="wg-timeline"]',
  river: '[data-testid="wg-river"] bx-batch-band',
};
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

test('the River opens within three times the Timeline time (en)', { timeout: 300000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-river-budget-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-river-budget-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer(index());
  const store = new Store(databasePath(home), undefined, { home });
  store.forecastSettings().save({ queues: 2, hoursPerDay: 4, night: { hours: 3, model: 'local' } });
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
  });
  const token = 'b'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  /** @type {Record<string, number[]>} */
  const ready = { timeline: [], river: [] };
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      const btn = (v) => `document.querySelector('[data-testid="wg-view-${v}"] button')`;
      await until(`!!${btn('river')} && !!document.querySelector('[data-testid="wg-stage"]')`, 60000);
      await evaluate(
        `window.longTasks = []; new PerformanceObserver((l) => window.longTasks.push(...l.getEntries().map((e) => [e.startTime, e.duration]))).observe({ type: 'longtask' }); true`,
      );
      // From the click to the view's first item drawn, then to the end of the last long task (none for 500 ms).
      const time = (v) =>
        evaluate(`new Promise((done) => {
          const t0 = performance.now();
          ${btn(v)}.click();
          const first = () => {
            if (!document.querySelector(${JSON.stringify(MARK[v])})) return requestAnimationFrame(first);
            requestAnimationFrame(() => {
              const shown = performance.now() - t0;
              const idle = () => {
                const last = window.longTasks.filter(([s]) => s >= t0).reduce((m, [s, d]) => Math.max(m, s + d), t0);
                if (performance.now() - last < 500) return setTimeout(idle, 50);
                done(Math.round(Math.max(shown, last - t0)));
              };
              idle();
            });
          };
          first();
        })`);
      for (let round = 0; round < 3; round++) {
        for (const v of /** @type {const} */ (['timeline', 'river'])) {
          // B-381: the River keeps the Workshop's view picker.
          await until(`!!${btn('backlog')}`, 10000);
          await evaluate(`${btn('backlog')}.click()`);
          await until(`!document.querySelector(${JSON.stringify(MARK[v])})`, 10000);
          await new Promise((done) => setTimeout(done, 1000));
          ready[v].push(await time(v));
        }
      }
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
  const budget = 3 * median(ready.timeline) + 50;
  assert.ok(
    median(ready.river) <= budget,
    `River ready in ${median(ready.river)} ms, budget ${budget} ms (ms per round: ${JSON.stringify(ready)})`,
  );
});
