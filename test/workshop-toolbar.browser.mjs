// @ts-check
// F-164-T70: one compact Workshop toolbar. Every control is a 🧱 Bricks icon button named in words (aria-label and
// tooltip) on one line with the counters; changing the view never moves a control: one a view does not use is disabled
// in place. Italian and English, at 1440 px; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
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

const CONTROLS = [
  'wg-view-graph',
  'wg-view-tree',
  'wg-layout-matrix',
  'wg-layout-treemap',
  'wg-layout-list',
  'wg-view-timeline',
  'wg-view-river',
  'wg-view-backlog',
  'wg-collapse-all',
  'wg-expand-all',
  'wg-show-done',
  'wg-hide-verify',
  'wg-hl-chain',
  'wg-hl-area',
  'wg-hl-record',
  'wg-lines-deps',
  'wg-lines-flow',
  'wg-zoom-out',
  'wg-zoom-in',
];
const NAMES = {
  en: {
    'wg-view-graph': 'Graph',
    'wg-layout-matrix': 'Kanban',
    'wg-show-done': 'Show done',
    'wg-hl-chain': 'Highlight: Chain',
  },
  it: {
    'wg-view-graph': 'Grafo',
    'wg-layout-matrix': 'Kanban',
    'wg-show-done': 'Mostra fatti',
    'wg-hl-chain': 'Evidenzia: Catena',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Workshop toolbar is one line of named icon buttons that never move (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-toolbar-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-toolbar-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const node = (n, area, hours, dependsOn = []) => ({
        id: `alpha:F-001-T0${n}`,
        repo: 'alpha',
        stepId: `F-001-T0${n}`,
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status: 'planned',
        state: 'available',
        areas: [area],
        area,
        remainingHours: hours,
        dependsOn,
        source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [node(1, 'core', 1), node(2, 'core', 2, ['alpha:F-001-T01']), node(3, 'docs', 3)],
        edges: [{ from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', kind: 'dependency' }],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 'k'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const button = (id) => `document.querySelector('[data-testid="${id}"] button')`;
      const boxes = `JSON.stringify(${JSON.stringify(CONTROLS)}.map((id) => {
      const b = document.querySelector('[data-testid="' + id + '"] button');
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return [Math.round(r.left), Math.round(r.top)];
    }))`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${button('wg-view-graph')} && !!document.querySelector('[data-testid="wg-stage"]')`, 30000);

          // Icons only, each named; the names are the language's words.
          for (const id of CONTROLS) {
            const b = await evaluate(
              `(() => { const b = ${button(id)}; return b && [b.getAttribute('aria-label') ?? '', b.innerText.trim()]; })()`,
            );
            assert.ok(b, `${id} is a Bricks icon button`);
            assert.ok(b[0], `${id} has a name`);
            assert.equal(b[1], '', `${id} shows no text`);
          }
          for (const [id, name] of Object.entries(NAMES[language]))
            assert.equal(await evaluate(`${button(id)}.getAttribute('aria-label')`), name, id);

          // One line: every control and the counters share the toolbar's row.
          const before = JSON.parse(await evaluate(boxes));
          const tops = new Set(before.map((b) => b[1]));
          const counts = await evaluate(`(() => {
          const c = document.querySelector('[data-testid="wg-counts"]').getBoundingClientRect();
          const z = ${button('wg-zoom-in')}.getBoundingClientRect();
          return [c.top < z.bottom && c.bottom > z.top, c.right <= z.left];
        })()`);
          assert.equal(Math.max(...tops) - Math.min(...tops), 0, 'every control on one line');
          assert.deepEqual(counts, [true, true], 'the counters on the same line, before the zoom');

          // Changing the view moves nothing; unused controls are disabled in place.
          const disabled = (id) => `${button(id)}.getAttribute('aria-disabled') === 'true'`;
          for (const [id, off] of /** @type {const} */ ([
            ['wg-layout-matrix', []],
            ['wg-layout-treemap', ['wg-lines-deps', 'wg-lines-flow', 'wg-zoom-in']],
            ['wg-layout-list', ['wg-lines-flow']],
            ['wg-view-tree', ['wg-lines-deps', 'wg-zoom-in']],
            ['wg-view-timeline', ['wg-lines-deps', 'wg-zoom-in']],
            ['wg-view-river', ['wg-lines-deps', 'wg-zoom-in']],
            ['wg-view-backlog', ['wg-lines-deps', 'wg-zoom-in']],
            ['wg-view-graph', []],
          ])) {
            await evaluate(`${button(id)}.click()`);
            await until(`${button(id)}.getAttribute('aria-pressed') === 'true'`, 5000);
            const now = JSON.parse(await evaluate(boxes));
            if (id === 'wg-view-timeline') {
              // F-170-T09 (owner 3a, the one exception): the side column folds on the Timeline and the toolbar takes its
              // width: every control stays on its line, the controls move left together, the zoom stays at the right end.
              const zoom = CONTROLS.length - 2;
              const shift = now[0][0] - before[0][0];
              const edge = now[zoom][0] - before[zoom][0];
              assert.ok(shift < 0, `${id}: the toolbar takes the folded column's width`);
              assert.deepEqual(
                now,
                before.map(([x, y], i) => [x + (i >= zoom ? edge : shift), y]),
                `${id}: the controls move together, on one line`,
              );
            } else assert.deepEqual(now, before, `${id}: nothing moves`);
            for (const o of off) assert.ok(await evaluate(disabled(o)), `${id}: ${o} disabled in place`);
            if (!off.length) assert.equal(await evaluate(disabled('wg-lines-deps')), false, `${id}: lines on`);
          }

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
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
}
