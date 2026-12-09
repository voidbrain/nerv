// @ts-check
// F-164-T29: the layout switch on the Workshop graph in Chrome (run `npm run build` first): Tree, Kanban (was Matrix) and Treemap,
// the choice remembered on this device; the matrix by area or project and by state or the Kanban preset (a running
// coding job is In progress, an open PR In PR), with flow and dependency lines; the treemap's projects, areas and
// records, a step's lineage highlighted when it is focused; axe clean in each; phone width. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

// B-221: text on a striped card (waiting, to verify) sits on a gradient axe cannot measure; textContrast measures it.
const MEASURED = 'measured with textContrast on the striped cards in this test';
// The hours line's ⏱ (an image node to axe on Linux, a covering span on macOS): measured the same way.
const AXE = axeRun('nerv-live-index-card', {
  '.wg-node.waiting': MEASURED,
  '.wg-node.verify': MEASURED,
  '.wg-node-meta': MEASURED,
});
const NO_FINDINGS = { violations: [], undecided: [] };

test(
  'layout switch: tree, matrix with the Kanban preset, treemap; remembered on this device',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-layouts-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-layouts-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, extra = {}) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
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
        step('alpha:F-001-T01'),
        step('alpha:F-001-T02', {
          state: 'locked',
          dependsOn: ['alpha:F-001-T01'],
          prs: [{ number: 4, state: 'open', ci: 'pending' }],
        }),
        step('beta:F-010-T01', { remainingHours: 4 }),
      ],
      edges: [{ from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false }],
      repos: [
        { id: 'alpha', emoji: '🚦', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      codingJobList: () => [
        {
          jobId: 'f-010-t01-aaaa1111',
          worktreeJob: 'f-010-t01-aaaa1111',
          repoId: 'beta',
          agent: 'claude',
          model: null,
          stepId: 'F-010-T01',
          started: '2026-12-04T10:00:00.000Z',
          state: 'running',
        },
      ],
    });
    const token = 'l'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const click = (sel) => `document.querySelector('${sel}').click()`;
    const pick = (sel, value) =>
      `(() => { const s = document.querySelector('${sel}'); s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`;
    /** The heading a card sits under: the column head whose left edge is the card's. */
    const columnOf = (id) =>
      `(() => { const c = document.querySelector('.wg-node[data-node-id="${id}"]'); return [...document.querySelectorAll('[data-testid="wg-head-col"]')].find((h) => h.style.left === c.style.left)?.querySelector('.wg-head-text').textContent.trim(); })()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const open = async () => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
          await evaluate(click('[data-testid="li-tab-graph"]'));
          await until(`!!document.querySelector('[data-testid="wg-layout-matrix"] button')`, 30000);
        };
        await open();
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-view-graph"] button').getAttribute('aria-pressed')`),
          'true',
        );

        // Kanban, Stages preset: the running job is In progress, the open PR In PR, the rest Planned.
        await evaluate(click('[data-testid="wg-layout-matrix"] button'));
        await until(`!!document.querySelector('[data-testid="wg-matrix-cols"]')`, 10000);
        await evaluate(pick('[data-testid="wg-matrix-cols"]', 'kanban'));
        // B-221: F-164-T59 added the To verify column between In PR and Done, deliberately.
        await until(`document.querySelectorAll('[data-testid="wg-head-col"]').length === 5`, 10000);
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('[data-testid="wg-head-col"] .wg-head-text')].map((h) => h.textContent.trim())`,
          ),
          ['Planned', 'In progress', 'In PR', 'To verify', 'Done'],
        );
        assert.equal(await evaluate(columnOf('alpha:F-001-T01')), 'Planned');
        assert.equal(await evaluate(columnOf('beta:F-010-T01')), 'In progress');
        assert.equal(await evaluate(columnOf('alpha:F-001-T02')), 'In PR');
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-stage"]').dataset.lines`),
          /^1 dependency · 2 flow$/,
        );
        // Rows by project: the icon names the project.
        await evaluate(pick('[data-testid="wg-matrix-rows"]', 'project'));
        await until(`document.querySelectorAll('[data-testid="wg-head-row"]').length === 2`, 10000);
        assert.match(await evaluate(`document.querySelector('[data-testid="wg-head-row"]').textContent`), /🚦/);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the matrix');
        assert.deepEqual(
          await evaluate(textContrast('nerv-live-index-card .wg-node')),
          [],
          'striped card text on the matrix',
        );

        // Remembered on this device: a reload keeps the matrix by project and Kanban.
        await open();
        await until(`document.querySelectorAll('[data-testid="wg-head-col"]').length === 5`, 10000);
        assert.equal(
          await evaluate(
            `document.querySelector('[data-testid="wg-layout-matrix"] button').getAttribute('aria-pressed')`,
          ),
          'true',
        );
        assert.equal(await evaluate(`document.querySelector('[data-testid="wg-matrix-rows"]').value`), 'project');

        // Treemap (F-164-T55: one level at a time): projects, then alpha's area, record and steps; no lines; a focused
        // step highlights its lineage.
        await evaluate(click('[data-testid="wg-layout-treemap"] button'));
        await until(`document.querySelectorAll('[data-testid="wg-head-project"]').length === 2`, 10000);
        for (const kind of ['project', 'area', 'record']) await evaluate(click(`[data-testid="wg-head-${kind}"]`));
        await until(`!!document.querySelector('.wg-node[data-node-id="alpha:F-001-T02"]')`, 10000);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-stage"]').dataset.lines`),
          '0 dependency · 0 flow',
        );
        // F-164-T70 (requirement changed: the line switches were removed here): they stay in place, disabled.
        assert.equal(
          await evaluate(
            `document.querySelector('[data-testid="wg-lines-flow"] button').getAttribute('aria-disabled')`,
          ),
          'true',
        );
        await evaluate(`document.querySelector('.wg-node[data-node-id="alpha:F-001-T02"]').focus()`);
        await until(`!!document.querySelector('.wg-node.lineage[data-node-id="alpha:F-001-T01"]')`, 5000);
        await evaluate(`document.activeElement?.blur()`);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the treemap');
        assert.deepEqual(
          await evaluate(textContrast('nerv-live-index-card .wg-node')),
          [],
          'striped card text on the treemap',
        );

        // Phone width: the treemap fits the screen.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(
          `(() => { const w = document.querySelector('[data-testid="wg-svg-wrap"]'); return w.scrollWidth <= w.clientWidth + 1; })()`,
          10000,
        );
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the phone');
        assert.deepEqual(
          await evaluate(textContrast('nerv-live-index-card .wg-node')),
          [],
          'striped card text on the phone',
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
