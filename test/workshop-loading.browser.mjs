// @ts-check
// F-196-T03 (owner 2026-12-09: "are Workshop, Summary and Timeline loaded at beginning?", "the updating phrases maybe
// can show a loader at beginning", "you choose, can be both"; 2026-12-10: "reading the modules still shows blank page.
// should i see bx-skeletons?"): the Workshop page reads the Steps, Summary and Timeline data at the start, so a tab
// shows its data at once; the first load shows a 🧱 Bricks bx-skeleton in the shape of the view, a refresh keeps the
// data and shows bx-spinner beside the snapshot time, and every refresh reads all three. Across the real store, the
// HTTP API and the page. In Chrome (run `npm run build` first), Italian and English, at 320 px, axe clean. Neutral
// invented data.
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

const CHART_SVG = 'measured by textContrast against the chart background';
const AXE = axeRun('nerv-app', {
  'bx-donut-chart svg': CHART_SVG,
  'bx-stacked-bar-chart svg': CHART_SVG,
  'bx-sunburst-chart svg': CHART_SVG,
});
const NO_FINDINGS = { violations: [], undecided: [] };

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Workshop reads every tab at the start, a skeleton first, a spinner on refresh (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-loading-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-loading-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [1, 2].map((n) => ({
          id: `alpha:F-001-T0${n}`,
          repo: 'alpha',
          stepId: `F-001-T0${n}`,
          parent: 'F-001',
          kind: 'step',
          title: `Invented step ${n}`,
          status: 'planned',
          state: 'available',
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          dependsOn: [],
          source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
        })),
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const screen = 'http://127.0.0.1/';
      const reads = { graph: 0, health: 0, gaps: 0, merged: 0 };
      /** The graph answers when the test lets it, as the Coordinator's 2 MB answer takes its time. */
      let open = () => {};
      let gate = new Promise((done) => (open = () => done(undefined)));
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndex: async () => ({ state: 'ready', screen, snapshot, unknown }),
        liveIndexGraph: async () => {
          reads.graph++;
          await gate;
          return { state: 'ready', screen, snapshot, unknown, graph };
        },
        liveIndexAreas: async () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexHealth: async () => {
          reads.health++;
          return {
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
          };
        },
        liveIndexGaps: async () => (reads.gaps++, { state: 'ready', gaps: [] }),
        liveIndexMerged: async () => (
          reads.merged++,
          { state: 'ready', weeks: ['2026-11-30', '2026-12-07'], repos: [{ repo: 'alpha', values: [2, 3] }] }
        ),
        workshopViews: () => ({ showDone: false, expanded: true }),
      });
      const token = 'e'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      // On the phone the Steps tab opens on its Tree view: any row drawn will do. F-197-T01 (requirement changed: the
      // Tree starts folded, so its first rows are project groups).
      const card = `document.querySelector('nerv-work-graph [data-node-id], nerv-work-graph .wg-tree-group')`;
      const skeleton = `document.querySelector('nerv-live-index-card bx-skeleton')`;
      const spinner = `document.querySelector('.ws-status bx-spinner')`;
      const q = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          await page('Emulation.setDeviceMetricsOverride', {
            width: 320,
            height: 720,
            deviceScaleFactor: 2,
            mobile: true,
          });
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });

          // First load: a skeleton in the view's place, no spinner, no "reading" line on the page.
          await until(`!!${skeleton}`, 30000);
          assert.equal(await evaluate(`!!${spinner}`), false, 'no spinner before the first answer');
          assert.equal(
            await evaluate(
              `[...document.querySelectorAll('[data-testid="wg-status"] p')].some((p) => p.checkVisibility())`,
            ),
            false,
            'no visible loading line: the skeleton says it',
          );
          await evaluate(AXE_SOURCE);
          const first = await evaluate(AXE);
          assert.deepEqual(first, NO_FINDINGS, `axe on the skeleton: ${JSON.stringify(first)}`);

          // The Summary's reads start with the page, not when its tab opens.
          open();
          await until(`!!${card}`, 10000);
          assert.equal(await evaluate(`!!${skeleton}`), false, 'the skeleton goes with the answer');
          assert.deepEqual(reads, { graph: 1, health: 1, gaps: 1, merged: 1 }, 'every tab read once at the start');

          // The Summary shows its data at once; the Timeline too, from the same graph.
          await evaluate(`${q('li-tab-summary')}.click()`);
          await until(`!!${q('li-summary-projects')}`, 2000);
          await evaluate(`${q('li-tab-graph')}.click()`);
          await until(`!!document.querySelector('[data-testid="wg-view-timeline"] button')`, 5000);
          await evaluate(`document.querySelector('[data-testid="wg-view-timeline"] button').click()`);
          await until(`!!${q('wg-timeline')}`, 5000);
          assert.deepEqual(reads, { graph: 1, health: 1, gaps: 1, merged: 1 }, 'no tab read again on switching');

          // Refresh: the data stays, a spinner beside the snapshot time, and every tab is read again.
          gate = new Promise((done) => (open = () => done(undefined)));
          await evaluate(`${q('ws-refresh')}.querySelector('button').click()`);
          await until(`!!${spinner}`, 5000);
          assert.equal(await evaluate(`!!${skeleton}`), false, 'no skeleton on a refresh');
          assert.ok(await evaluate(`!!${q('wg-timeline')}`), 'the view keeps its data');
          // The header line with its spinner (the Timeline's own axe pass is test/workshop-timeline.browser.mjs).
          const busy = await evaluate(axeRun('nerv-page-header'));
          assert.deepEqual(busy, NO_FINDINGS, `axe with the spinner: ${JSON.stringify(busy)}`);
          open();
          await until(`!${spinner}`, 10000);
          assert.deepEqual(reads, { graph: 2, health: 2, gaps: 2, merged: 2 }, 'a refresh reads every tab');
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        open();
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
