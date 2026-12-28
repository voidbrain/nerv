// @ts-check
// F-181-T14 (river v2, owner 2026-12-11: "the future is a flow"): under the queues the river draws the work in no
// batch, in Workshop order under estimate labels, owner steps (🧑) among it, each chip with its project, a line from a
// step to the pool step that needs it, and the milestones the forecast places (F-181-T44: areas, and features with at
// least 5 open steps), and last the parked steps, folded to their count. A chip opens its step. Italian and English; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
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

const WORDS = {
  en: {
    tier: 'Model tier: strong',
    // F-181-T33 (the mock): the pool's head says its order and who picks from it.
    pool: 'Not in a batch yet · Workshop order · each queue picks from the top',
    owner: 'your step',
    parked: 'Parked (1)',
    area: 'area core complete',
    feature: 'Alpha:F-001 complete',
    idle: "Nothing runs in NERV's queue store: a batch tracked outside it does not show as Running.",
  },
  it: {
    idle: 'Niente è in corso nelle code di NERV: un lotto tenuto fuori da esse non appare In corso.',
    pool: "Non ancora in un lotto · ordine del Workshop · ogni coda prende dall'alto",
    owner: 'passo tuo',
    tier: 'Livello del modello: forte',
    parked: 'Parcheggiati (1)',
    area: 'area core completata',
    feature: 'Alpha:F-001 completata',
  },
};

const step = (stepId, over) => ({
  id: `alpha:${stepId}`,
  repo: 'alpha',
  stepId,
  parent: 'F-001',
  kind: 'step',
  status: 'planned',
  state: 'available',
  areas: ['core'],
  area: 'core',
  agentHours: 1,
  remainingHours: 1,
  dependsOn: [],
  source: { file: `docs/work/tasks/${stepId}.json`, url: null },
  ...over,
});

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the river's pool: the work in no batch, owner steps, lines and milestones (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-river-pool-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-river-pool-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          step('F-001-T01', { title: 'Invented agent step', placement: 1 }),
          step('F-001-T02', {
            title: 'Invented owner check',
            placement: 2,
            ownerKind: 'check',
            ownerHours: 0.25,
            agentHours: 0,
            remainingHours: 0.25,
          }),
          step('F-001-T03', {
            title: 'Invented step after the check',
            tier: 'strong',
            placement: 3,
            state: 'locked',
            agentReady: false,
            dependsOn: ['alpha:F-001-T02'],
          }),
          step('F-002-T01', {
            title: 'Invented parked step',
            placement: 4,
            parent: 'F-002',
            areas: ['edge'],
            area: 'edge',
          }),
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexPositions: () => ({
          state: 'ready',
          positions: { now: [], areas: {}, queues: [], parked: ['alpha:F-002-T01'] },
          positionsBase: 'a'.repeat(64),
          areaOrder: [],
          areasBase: 'b'.repeat(64),
        }),
      });
      const token = 's'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      const text = (sel) => `(${q(sel)}?.innerText ?? '').replace(/\\s+/g, ' ')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="li-tab-graph"]')}`, 30000);
          await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
          await until(`!!${q('[data-testid="wg-view-river"] button')}`, 10000);
          await evaluate(`${q('[data-testid="wg-view-river"] button')}.click()`);
          // F-181-T33: the pool opens as the mock's flow; this case reads its grouped list, a click away.
          await until(
            `document.querySelectorAll('[data-testid="wg-river"] bx-river .bx-rv-views button').length === 2`,
            10000,
          );
          await evaluate(
            `document.querySelectorAll('[data-testid="wg-river"] bx-river .bx-rv-views button')[1].click()`,
          );
          const pool = `${q('[data-testid="wg-river"] bx-river .bx-rv-pool')}`;
          await until(`!!${pool}`, 10000);
          assert.equal(await evaluate(`${pool}.getAttribute('aria-label')`), w.pool);
          // B-338 (owner 2026-12-12: Running empty while two queues work): with no batch in NERV's queue store the
          // river says why nothing shows as Running.
          assert.equal(await evaluate(text('[data-testid="rv-idle"]')), w.idle);
          const chips = await evaluate(
            `[...${pool}.querySelectorAll('[data-pool-step]')].map((c) => [c.dataset.poolStep, c.innerText.replace(/\\s+/g, ' ').trim()])`,
          );
          assert.deepEqual(
            chips.map(([id]) => id),
            ['Alpha:F-001-T02', 'Alpha:F-001-T03'],
            'the work in no batch, in Workshop order; the agent step runs in the first batch',
          );
          assert.match(chips[0][1], /🧑/, 'the owner step is marked');
          assert.match(chips[0][1], new RegExp(w.owner), 'and says so in words');
          // F-185-T25: a step's model tier is its chip's bars, the words on hover; a step without one has none.
          assert.deepEqual(
            await evaluate(
              `[...${pool}.querySelectorAll('[data-pool-step] bx-level-bars')].map((m) => [m.closest('[data-pool-step]').dataset.poolStep, m.querySelectorAll('rect[data-on]').length, m.title])`,
            ),
            [['Alpha:F-001-T03', 3, w.tier]],
          );
          // F-238-T08: the chip looked at shows its line. Changed with F-238-T11 (was: with the switch on): the switch
          // draws the batches' lines, a pool step's only with its card (🧱 Bricks B-106-T01).
          await evaluate(`document.querySelector('[data-testid="wg-lines-deps"] button').click()`);
          await evaluate(`${pool}.querySelector('[data-pool-step="Alpha:F-001-T03"]').focus()`);
          await until(`${q('[data-testid="wg-river"]')}.querySelectorAll('bx-river .bx-wg-line').length > 0`, 5000);
          const lines = await evaluate(
            `[...${q('[data-testid="wg-river"]')}.querySelectorAll('bx-river .bx-wg-line')].map((g) => g.dataset.line)`,
          );
          assert.ok(
            lines.includes('Alpha:F-001-T02->Alpha:F-001-T03'),
            `a line ends at the chip: ${JSON.stringify(lines)}`,
          );
          const all = await evaluate(text('[data-testid="wg-river"] bx-river .bx-rv-pool'));
          assert.ok(all.includes(w.area), `the area milestone: ${all}`);
          // F-181-T44 (owner rule, F-181-T36): F-001 has 3 open steps, fewer than 5: no feature milestone.
          assert.ok(!all.includes(w.feature), `no milestone for a small feature: ${all}`);
          // The parked steps come after the pool, folded to their count; opened, they name the step.
          const parked = q('[data-testid="wg-river"] bx-river .bx-rv-parked details');
          await until(`!!${parked}`, 5000);
          assert.equal(await evaluate(`${parked}.querySelector('summary').innerText.trim()`), w.parked);
          assert.equal(await evaluate(`${parked}.open`), false, 'folded');
          await evaluate(`${parked}.querySelector('summary').click()`);
          await until(`${parked}.open && ${parked}.innerText.includes('Invented parked step')`, 5000);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
            { violations: [], undecided: [] },
          );
          await evaluate(`${pool}.querySelector('[data-pool-step="Alpha:F-001-T03"]').click()`);
          await until(
            `(${q('[data-testid="wg-detail"]')}?.innerText ?? '').includes('Invented step after the check')`,
            10000,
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
