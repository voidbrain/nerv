// @ts-check
// F-181-T27 (owner 2026-12-11: "thinking about hide them when not scrolling dragging."): the Workshop view and the
// river's scroll areas (the river, the plan column, the batch panel) take 🧱 Bricks' scrollbars through data-bx-host
// (bricks:B-050-T01, 0.28.0): thin, hidden until the area is hovered, then in the workspace's muted colour. Italian and
// English; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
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
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const id = (n) => `F-001-T${String(n).padStart(2, '0')}`;
const step = (n) => ({
  id: `alpha:${id(n)}`,
  repo: 'alpha',
  stepId: id(n),
  parent: 'F-001',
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
});

const AREAS = {
  view: '[data-testid="wg-view"]',
  river: '[data-testid="wg-river"] bx-river',
  plan: '[data-testid="rv-plan"]',
  panel: '[data-testid="rv-panel"]',
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Workshop's scroll areas have thin scrollbars, shown on hover (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-scrollbars-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-scrollbars-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: Array.from({ length: 30 }, (_, i) => step(i + 1)),
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(databasePath(home), undefined, { home });
      store.forecastSettings().save({ queues: 2, hoursPerDay: 4, night: { hours: 3, model: 'local' } });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 'c'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="wg-view-river"] button')}`, 30000);
          await evaluate(`${q('[data-testid="wg-view-river"] button')}.click()`);
          await until(`!!${q('[data-testid="wg-river"] [data-batch-id="q1-b1"] button')}`, 15000);
          // The workspace's muted colour as the browser resolves it, the thumb the areas should show.
          const muted = await evaluate(`(() => {
          const p = document.createElement('i');
          p.style.color = 'var(--muted)';
          ${q('[data-testid="wg-river"]')}.append(p);
          const c = getComputedStyle(p).color;
          p.remove();
          return c;
        })()`);
          const look = (sel) =>
            evaluate(`(() => {
          const s = getComputedStyle(${q(sel)});
          return [s.scrollbarWidth, s.scrollbarColor];
        })()`);
          // Each area thin and hidden with the pointer away, then the muted thumb while hovered.
          const check = async (/** @type {[string, string][]} */ areas) => {
            await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
            for (const [name, sel] of areas) {
              const [width, colour] = await look(sel);
              assert.equal(width, 'thin', `${name}: thin`);
              assert.equal(colour, 'rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)', `${name}: hidden until hovered`);
            }
            for (const [name, sel] of areas) {
              const { x, y } = await evaluate(`(() => {
              const r = ${q(sel)}.getBoundingClientRect();
              return { x: Math.round(r.left + Math.min(r.width / 2, 40)), y: Math.round(r.top + Math.min(r.height / 2, 40)) };
            })()`);
              await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
              const [, colour] = await look(sel);
              assert.equal(colour, `${muted} rgba(0, 0, 0, 0)`, `${name}: the muted thumb while hovered`);
            }
          };
          // The plan column shows while no batch is picked; a batch click opens its panel in its place.
          await check(Object.entries(AREAS).filter(([name]) => name !== 'panel'));
          await evaluate(`${q('[data-testid="wg-river"] [data-batch-id="q1-b1"] button')}.click()`);
          await until(`!!${q(AREAS.panel)}`, 5000);
          await check([['panel', AREAS.panel]]);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
            { violations: [], undecided: [] },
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
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
}
