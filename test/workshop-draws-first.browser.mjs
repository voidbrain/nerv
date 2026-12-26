// @ts-check
// B-546-T01: with /api/modules held open, /workshop draws its views and reads their data; once the list answers with
// the coordinator module off, the page hides the Workshop and says so. On /full, module-owned cards draw too and hide
// once their modules answer off. After a failed /api/modules read, the list is asked again by itself. In Chrome (run
// `npm run build` first), English and Italian, axe clean, phone width. Neutral invented data.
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

const AXE = axeRun('nerv-dashboard');
const NO_FINDINGS = { violations: [], undecided: [] };
const OFF_MODULES = [
  {
    id: 'coordinator',
    name: 'Coordinator',
    on: false,
    reachable: null,
    tools: 2,
    packs: [],
    servers: ['coordinator'],
  },
  {
    id: 'fpvbuddy',
    name: 'FPVBuddy',
    on: false,
    reachable: null,
    tools: 1,
    packs: ['fpv'],
    servers: [],
  },
];

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      loading: 'Reading the modules',
      off: 'The work index module is off: turn it on in Modules, on the dashboard.',
    },
  ],
  [
    'it',
    {
      loading: 'Lettura dei moduli',
      off: 'Il modulo dell’indice del lavoro è spento: accendilo in Moduli, sulla dashboard.',
    },
  ],
])) {
  test(
    `the Workshop draws while /api/modules is held open, hides when off, and retries after a failure (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-draws-first-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-draws-first-home-'));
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
      const reads = { graph: 0, health: 0, gaps: 0, merged: 0, modules: 0 };
      let failing = false;
      let release = () => {};
      let gate = Promise.resolve();
      const hold = () => {
        gate = new Promise((done) => {
          release = () => done(undefined);
        });
      };
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        modules: async () => {
          reads.modules++;
          await gate;
          if (failing) throw new Error('Invented module read failure');
          return OFF_MODULES;
        },
        liveIndex: async () => ({ state: 'ready', screen, snapshot, unknown }),
        liveIndexGraph: async () => {
          reads.graph++;
          return { state: 'ready', screen, snapshot, unknown, graph };
        },
        liveIndexAreas: async () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexRunway: async () => ({ state: 'ready', runway: [], nothingToDo: [], unknown: [] }),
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
        agenda: async () => ({
          state: 'ready',
          agenda: { day: '2026-12-06', todo: [], done: [], merged: [], running: [], inReview: [], next: [] },
          repos: graph.repos,
          commands: [],
        }),
        workshopViews: () => ({ showDone: false, expanded: true }),
      });
      const token = 'm'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const code = async () =>
        (
          await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json()
        ).code;
      const arrived = async (/** @type {() => boolean} */ ok, /** @type {string} */ why) => {
        for (let i = 0; i < 100 && !ok(); i++) await new Promise((done) => setTimeout(done, 100));
        assert.equal(ok(), true, why);
      };
      const node = `document.querySelector('nerv-work-graph .wg-node[data-node-id="alpha:F-001-T01"]')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          // 1. /api/modules held open: /workshop draws its views and reads their data without waiting.
          hold();
          await page('Page.navigate', { url: origin + '/workshop#code=' + (await code()) });
          await until(`!!${node}`, 30000);
          await until(`!!document.querySelector('[data-testid="ws-age"]')`, 10000);
          await arrived(
            () =>
              reads.modules === 1 && reads.graph > 0 && reads.health === 1 && reads.gaps === 1 && reads.merged === 1,
            `all Workshop data read while /api/modules waits: ${JSON.stringify(reads)}`,
          );
          assert.equal(
            await evaluate(`document.body.textContent.includes(${JSON.stringify(words.loading)})`),
            false,
            'does not wait behind Reading the modules',
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe while /api/modules is held open');

          // Once /api/modules answers with coordinator off, the Workshop and its header status hide and the page says so.
          release();
          await until(`!document.querySelector('nerv-live-index-card')`, 10000);
          await until(`document.querySelector('main')?.textContent.includes(${JSON.stringify(words.off)})`, 10000);
          assert.equal(
            await evaluate(`!!document.querySelector('[data-testid="ws-age"]')`),
            false,
            'snapshot age gone',
          );
          assert.equal(
            await evaluate(`!!document.querySelector('[data-testid="ws-screen"]')`),
            false,
            'index link gone',
          );
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe once coordinator is off');
          await page('Emulation.setDeviceMetricsOverride', {
            width: 320,
            height: 720,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await until(`document.documentElement.scrollWidth <= 320`, 5000);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe at phone width');
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 1000,
            deviceScaleFactor: 1,
            mobile: false,
          });

          // 2. /full does not wait on /api/modules either, and hides every card of a switched-off module once it answers.
          hold();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/full#code=' + (await code()) });
          await until(
            `!!document.querySelector('nerv-live-index-card') && !!document.querySelector('nerv-agenda-card') && !!document.querySelector('nerv-batteries-panel')`,
            30000,
          );
          release();
          await until(
            `!document.querySelector('nerv-live-index-card') && !document.querySelector('nerv-agenda-card') && !document.querySelector('nerv-batteries-panel')`,
            10000,
          );

          // 3. A failed /api/modules read (not a full queue) is asked again by itself until it answers.
          const before = reads.modules;
          failing = true;
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/workshop#code=' + (await code()) });
          await until(`!!${node}`, 30000);
          await arrived(() => reads.modules >= before + 2, `modules retried while failing: ${reads.modules - before}`);
          failing = false;
          await until(`!document.querySelector('nerv-live-index-card')`, 30000);
          await until(`document.querySelector('main')?.textContent.includes(${JSON.stringify(words.off)})`, 10000);
          assert.ok(reads.modules >= before + 3, `modules answered on retry: ${reads.modules - before}`);
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        release();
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
