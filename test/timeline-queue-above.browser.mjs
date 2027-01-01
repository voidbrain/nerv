// @ts-check
// B-612-T04: steps held by a queue above the saved number of queues are planned on no other queue on the Timeline, and
// the Timeline says who holds them in the River's words (en and it). Axe clean. In Chrome (run `npm run build` first).
// Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { pinClock } from './fixtures/clock.mjs';

const CLOCK = pinClock();
const WORDS = {
  en: {
    steps: 'holds 2 steps, over the number you set',
    job: 'finishes its job, over the number you set',
    over: 'over the number you set',
  },
  it: {
    steps: 'tiene 2 passi, oltre il numero che hai scelto',
    job: 'finisce il suo job, oltre il numero che hai scelto',
    over: 'oltre il numero che hai scelto',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Timeline keeps steps of queues above the number off other queues (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-tl-above-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-tl-above-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const node = (n) => ({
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
        placement: n,
        remainingHours: 2,
        dependsOn: [],
        source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [...measuredSteps(), ...[1, 2, 3, 4].map(node)],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      store.forecastSettings().save({ queues: 1, hoursPerDay: 8 });
      // Queue 2 holds two open steps with no running job; Queue 3 finishes a running job.
      store.queues().freeze(2, ['alpha:F-001-T01', 'alpha:F-001-T02']);
      store.queues().freeze(3, ['alpha:F-001-T04']);
      store.queues().start(3, 'alpha:F-001-T04', 'claude');
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 'a'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      const gantt = 'nerv-timeline bx-gantt';
      const pick = (sel, value) =>
        `(() => { const s = ${q(sel)}; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change')); })()`;
      const shownSteps = `[...document.querySelectorAll('${gantt} .bx-gantt-item-short')].map((e) => e.textContent.trim())`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 30000);
          await until(`document.documentElement.lang === '${language}'`, 10000);
          await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
          await until(`!!${q('[data-testid="tl-over"]')}`, 10000);

          // Even in the default folded Areas view, the Timeline names the queues above the number that hold steps.
          const overLine = await evaluate(`${q('[data-testid="tl-over"]')}.textContent.trim()`);
          assert.ok(overLine.includes(`Q-02: ${w.steps}`), overLine);
          assert.ok(overLine.includes(`Q-03: ${w.job}`), overLine);

          // In Batches, each held queue has its own row with the River's words, and Q-01 takes only the unheld step.
          await evaluate(pick('[data-testid="tl-rows"] select', 'queue'));
          await until(
            `!!${q(`${gantt} [data-gantt-group="q2"]`)} && !!${q(`${gantt} [data-gantt-group="q3"]`)}`,
            10000,
          );
          const head = (group) =>
            evaluate(`${q(`${gantt} [data-gantt-group="${group}"]`)}.textContent.replace(/\\s+/g, ' ').trim()`);
          assert.ok(!(await head('q1')).includes(w.over), 'Q-01 is within the number');
          assert.ok((await head('q2')).includes(`Q-02 · ${w.steps}`), await head('q2'));
          assert.ok((await head('q3')).includes(`Q-03 · ${w.job}`), await head('q3'));

          // Folding Q-02 and Q-03 leaves only Q-01's own unheld step; neither held batch is planned on Q-01.
          await evaluate(`${q(`${gantt} [data-gantt-group="q2"]`)}.click()`);
          await evaluate(`${q(`${gantt} [data-gantt-group="q3"]`)}.click()`);
          await until(`${shownSteps}.length === 1`, 5000);
          assert.deepEqual(await evaluate(shownSteps), ['F-001-T03']);

          // Folding Q-01 and opening Q-02 shows only Q-02's held steps.
          await evaluate(`${q(`${gantt} [data-gantt-group="q1"]`)}.click()`);
          await evaluate(`${q(`${gantt} [data-gantt-group="q2"]`)}.click()`);
          await until(`${shownSteps}.length === 2`, 5000);
          assert.deepEqual(await evaluate(shownSteps), ['F-001-T01', 'F-001-T02']);

          // Folding Q-02 and opening Q-03 shows only Q-03's held step.
          await evaluate(`${q(`${gantt} [data-gantt-group="q2"]`)}.click()`);
          await evaluate(`${q(`${gantt} [data-gantt-group="q3"]`)}.click()`);
          await until(`${shownSteps}.length === 1`, 5000);
          assert.deepEqual(await evaluate(shownSteps), ['F-001-T04']);

          // Raising the what-if queue count to 2 clears Q-02's over-number label while keeping Q-03's.
          await evaluate(pick('[data-testid="tl-queues"] select', '2'));
          await until(`!${q('[data-testid="tl-over"]')}.textContent.includes('Q-02')`, 5000);
          assert.ok(!(await head('q2')).includes(w.over), 'Q-02 is inside the what-if count');
          assert.ok((await head('q3')).includes(`Q-03 · ${w.job}`), 'Q-03 stays above 2');

          await evaluate(AXE_SOURCE);
          const MEASURED = 'textContrast(nerv-timeline)';
          assert.deepEqual(await evaluate(textContrast('nerv-timeline')), [], 'text contrast');
          const measured = {
            '.bx-gantt-tick': MEASURED,
            'button[data-gantt-group]': MEASURED,
            'span[aria-label^="Q-"]': MEASURED,
          };
          for (const part of ['nerv-timeline bx-gantt', '[data-testid="tl-over"]'])
            assert.deepEqual(await evaluate(axeRun(part, measured)), { violations: [], undecided: [] }, `axe ${part}`);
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
