// @ts-check
// F-164-T70: one compact Workshop toolbar. Every control is a 🧱 Bricks icon button named in words (aria-label and
// tooltip); changing the view never moves a control: one a view does not use is disabled in place.
// F-212-T01 (owner 2026-12-12, requirement changed from F-210-T01's two rows: "i asked you to separate buttons but to
// use toolbars, not to go new line"): one 🧱 Bricks bx-toolbar, its groups apart (separator, gap) on one row; a group
// moves whole to the next line only when the row is out of room, never a wider page. The River's controls are one
// toolbar too, each label beside its control. Italian and English, at 1440 and 390 px; axe clean. In Chrome (run
// `npm run build` first). Neutral invented data.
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
];
// One toolbar of whole groups: one row when there is room, several rows of whole groups when not, never wider.
const LAYOUT = `JSON.stringify((() => {
  const top = (b) => Math.round(b.getBoundingClientRect().top);
  const bar = document.querySelector('[data-testid="wg-bar"]');
  const buttons = ${JSON.stringify(CONTROLS)}.map((id) => bar.querySelector('[data-testid="' + id + '"] button'));
  if (buttons.includes(null)) return { missing: true };
  const groups = [...bar.querySelectorAll('bx-toolbar-group')].map(
    (g) => new Set([...g.querySelectorAll('button')].map(top)).size,
  );
  return {
    toolbar: bar.getAttribute('role') === 'toolbar' && groups.length >= 5,
    rows: new Set(buttons.map(top)).size,
    splitGroups: groups.filter((n) => n > 1).length,
    wider: document.documentElement.scrollWidth > innerWidth + 1,
  };
})())`;
// The River's toolbar: its controls on one row, each label's text on its control's line (F-181-T17: Queues in parallel
// moved to the Run block).
const RIVER = `JSON.stringify((() => {
  const bar = document.querySelector('[data-testid="rv-tools"]');
  const controls = ['rv-search', 'rv-stack-all'].map((id) => document.querySelector('[data-testid="' + id + '"]'));
  if (!bar || controls.includes(null)) return { missing: true };
  const mid = (r) => Math.round((r.top + r.bottom) / 2);
  const beside = [...bar.querySelectorAll('label')].every((l) => {
    const c = l.querySelector('select, input').getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(l.firstChild);
    const text = range.getBoundingClientRect();
    return text.right <= c.left && text.bottom > c.top && text.top < c.bottom;
  });
  return {
    toolbar: bar.getAttribute('role') === 'toolbar',
    // Controls of different heights centre on one line: a row starts where a middle is 8 px below the last.
    rows: controls
      .map((c) => mid(c.getBoundingClientRect()))
      .sort((a, b) => a - b)
      .filter((m, i, all) => i === 0 || m - all[i - 1] > 8).length,
    mids: controls.map((c) => mid(c.getBoundingClientRect())),
    beside,
  };
})())`;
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
    `the Workshop toolbar is one row of groups apart, nothing moves (${language})`,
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

          // One toolbar, its groups apart on one row; the counters before the zoom.
          assert.deepEqual(
            JSON.parse(await evaluate(LAYOUT)),
            { toolbar: true, rows: 1, splitGroups: 0, wider: false },
            'one row of whole groups (1440 px)',
          );
          const before = JSON.parse(await evaluate(boxes));
          const counts = await evaluate(`(() => {
          const c = document.querySelector('[data-testid="wg-counts"]').getBoundingClientRect();
          const z = document.querySelector('[data-testid="wg-zoom-fit"]').getBoundingClientRect();
          return [c.top < z.bottom && c.bottom > z.top, c.right <= z.left];
        })()`);
          assert.deepEqual(counts, [true, true], 'the counters on the tools line, before the zoom');

          // Changing the view moves nothing; unused controls are disabled in place.
          const disabled = (id) => `${button(id)}.getAttribute('aria-disabled') === 'true'`;
          for (const [id, off] of /** @type {const} */ ([
            ['wg-layout-matrix', []],
            ['wg-layout-treemap', ['wg-lines-deps', 'wg-lines-flow']],
            ['wg-layout-list', ['wg-lines-flow']],
            ['wg-view-tree', ['wg-lines-deps']],
            ['wg-view-timeline', ['wg-lines-deps']],
            // F-181-T29 (owner 2026-12-13): the River uses the Dependency lines switch (on there by default).
            ['wg-view-river', ['wg-lines-flow']],
            ['wg-view-backlog', ['wg-lines-deps']],
            ['wg-view-graph', []],
          ])) {
            await evaluate(`${button(id)}.click()`);
            await until(`${button(id)}.getAttribute('aria-pressed') === 'true'`, 5000);
            const now = JSON.parse(await evaluate(boxes));
            if (id === 'wg-view-timeline') {
              // F-170-T09 (owner 3a, the one exception): the side column folds on the Timeline and the toolbar takes its
              // width: every control stays on its line and the controls move left together (F-205-T03: no zoom here).
              const shift = now[0][0] - before[0][0];
              assert.ok(shift < 0, `${id}: the toolbar takes the folded column's width`);
              assert.deepEqual(
                now,
                before.map(([x, y]) => [x + shift, y]),
                `${id}: the controls move together, on their rows`,
              );
            } else if (id === 'wg-view-river') {
              // F-181-T33 (the mock): the River folds the side column too and hides the search and filters, which do
              // not apply to it: the toolbar moves up and left as one, every control on its row.
              const dx = now[0][0] - before[0][0];
              const dy = now[0][1] - before[0][1];
              assert.ok(dx < 0 && dy < 0, `${id}: the toolbar takes the folded column's and the filters' room`);
              assert.deepEqual(
                now,
                before.map(([x, y]) => [x + dx, y + dy]),
                `${id}: the controls move together, on their rows`,
              );
            } else assert.deepEqual(now, before, `${id}: nothing moves`);
            for (const o of off) assert.ok(await evaluate(disabled(o)), `${id}: ${o} disabled in place`);
            if (!off.length) assert.equal(await evaluate(disabled('wg-lines-deps')), false, `${id}: lines on`);
          }

          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), { violations: [], undecided: [] }, 'axe');

          // The River's controls: one toolbar on one row, labels beside their controls.
          await evaluate(`${button('wg-view-river')}.click()`);
          await until(`!!document.querySelector('[data-testid="rv-search"]')`, 10000);
          assert.ok(await evaluate(`!document.querySelector('[data-testid="rv-tools"] [data-testid="rv-queues"]')`));
          const river = JSON.parse(await evaluate(RIVER));
          assert.deepEqual(
            { ...river, mids: [] },
            { toolbar: true, rows: 1, beside: true, mids: [] },
            river.mids.join(),
          );
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="rv-tools"]')),
            { violations: [], undecided: [] },
            'axe River toolbar',
          );
          await evaluate(`${button('wg-view-graph')}.click()`);
          await until(`${button('wg-view-graph')}.getAttribute('aria-pressed') === 'true'`, 5000);

          // On a phone the toolbar becomes several rows of whole groups.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
          });
          await until(`innerWidth === 390`, 10000);
          const phone = JSON.parse(await evaluate(LAYOUT));
          assert.ok(phone.rows > 1, `several rows at 390 px: ${phone.rows}`);
          assert.deepEqual(
            { ...phone, rows: 0 },
            { toolbar: true, rows: 0, splitGroups: 0, wider: false },
            'whole groups, nothing wider (390 px)',
          );
          assert.deepEqual(
            await evaluate(axeRun('nerv-live-index-card')),
            { violations: [], undecided: [] },
            'axe (390 px)',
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
