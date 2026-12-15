// @ts-check
// F-181-T21 (river v2, docs/design/river-v2.md, second pass, row 14): What if: +1 agent now in the Run block redraws
// the river in place with a change label on what moved and one summary line with Apply and Discard, and a toggle to
// the A/B split; Apply changes Queues in parallel (the Timeline's one setting), Discard leaves it unchanged. Italian
// and English; axe clean. In Chrome (run `npm run build` first). Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const CLOCK = pinClock();

const WORDS = {
  en: {
    button: 'What if: +1 agent now',
    summary: /^What if: \+1 agent now · \d+ batch(es)? move/,
    earlier: /^starts \d+ h earlier$/,
    added: 'new',
    split: 'Side by side',
    plan: 'Plan',
    whatIf: 'What if',
    apply: 'Apply',
    discard: 'Discard',
  },
  it: {
    button: 'E se: +1 agente adesso',
    summary: /^E se: \+1 agente adesso · \d+ lott[oi] si spost/,
    earlier: /^parte \d+ h prima$/,
    added: 'nuovo',
    split: 'Affiancati',
    plan: 'Piano',
    whatIf: 'E se',
    apply: 'Applica',
    discard: 'Scarta',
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
  agentHours: 2,
  remainingHours: 2,
  dependsOn: [],
  source: { file: `docs/work/tasks/${stepId}.json`, url: null },
  ...over,
});

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `What if: +1 agent now previews in the river, then Apply or Discard (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-what-if-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-what-if-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      // Thirty agent steps of 2 h for one queue: a second queue takes some, so later batches start earlier.
      const nodes = Array.from({ length: 30 }, (_, i) => {
        const id = `F-001-T${String(i + 1).padStart(2, '0')}`;
        return step(id, { title: `Invented step ${i + 1}`, placement: i + 1 });
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes,
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 's'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const saved = async () =>
        await (
          await fetch(origin + '/api/live-index/forecast-settings', { headers: { authorization: 'Bearer ' + token } })
        ).json();
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      const river = '[data-testid="wg-river"] bx-river';
      const button = q('[data-testid="rv-run"] [data-testid="rv-what-if"]');
      const line = q(`${river} .bx-rv-whatif`);
      const action = (a) => q(`${river} .bx-rv-whatif [data-whatif-action="${a}"]`);
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 900,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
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
          await until(`!!${button}`, 10000);
          assert.equal(await evaluate(`${button}.textContent.trim()`), w.button);
          assert.ok(await evaluate(`!${line}`), 'no what-if line before the button');

          // The preview in place: a summary line, a new queue's batch dashed, a change label on what moved.
          await evaluate(`${button}.click()`);
          await until(`!!${line}`, 5000);
          assert.match(await evaluate(`${q(`${river} .bx-rv-whatif-summary`)}.textContent.trim()`), w.summary);
          assert.equal(await evaluate(`${action('apply')}.textContent.trim()`), w.apply);
          assert.equal(await evaluate(`${action('discard')}.textContent.trim()`), w.discard);
          assert.equal(await evaluate(`${action('split')}.textContent.trim()`), w.split);
          assert.ok(await evaluate(`!!${q(`${river} bx-batch-band[data-whatif]`)}`), "the new queue's batch is dashed");
          const labels = `[...document.querySelectorAll('${river} .bx-rv-change')].map((b) => b.textContent.trim())`;
          assert.ok((await evaluate(labels)).includes(w.added), 'the new batch says new');
          assert.ok(
            (await evaluate(labels)).some((t) => w.earlier.test(t)),
            'a later batch says it starts earlier',
          );
          assert.equal((await saved()).queues ?? 1, 1, 'a preview saves nothing');
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"] bx-river', { 'bx-river': 'textContrast(nerv-river)' })),
            {
              violations: [],
              undecided: [],
            },
          );

          // The A/B split: the plan on the left, the what-if on the right.
          await evaluate(`${action('split')}.click()`);
          await until(`!!${q(`${river} .bx-rv-side[data-side="plan"]`)}`, 5000);
          assert.equal(
            await evaluate(`${q(`${river} .bx-rv-side[data-side="plan"]`)}.getAttribute('aria-label')`),
            w.plan,
          );
          assert.equal(
            await evaluate(`${q(`${river} .bx-rv-side[data-side="whatif"]`)}.getAttribute('aria-label')`),
            w.whatIf,
          );
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"] bx-river', { 'bx-river': 'textContrast(nerv-river)' })),
            {
              violations: [],
              undecided: [],
            },
          );

          // Discard: the river and the setting are as they were.
          await evaluate(`${action('discard')}.click()`);
          await until(`!${line}`, 5000);
          assert.ok(await evaluate(`!${q(`${river} .bx-rv-change`)}`), 'no change label left');
          assert.equal((await saved()).queues ?? 1, 1, 'Discard leaves Queues in parallel unchanged');
          assert.equal(await evaluate(`${q('[data-testid="rv-queues"]')}.dataset.queues`), '1');

          // Apply: Queues in parallel, the Timeline's one setting, takes the what-if.
          await evaluate(`${button}.click()`);
          await until(`!!${line}`, 5000);
          await evaluate(`${action('apply')}.click()`);
          await until(`!${line}`, 5000);
          let s = await saved();
          for (let i = 0; i < 50 && s.queues !== 2; i++) s = await new Promise((r) => setTimeout(r, 100)).then(saved);
          assert.equal(s.queues, 2, 'Apply sets two queues in parallel');
          await until(`${q('[data-testid="rv-queues"]')}.dataset.queues === '2'`, 5000);
          assert.ok(await evaluate(`!${q(`${river} .bx-rv-change`)}`), 'no change label after Apply');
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
