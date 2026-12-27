// @ts-check
// F-216-T05: in a running batch's panel the step whose job NERV runs shows its actions as a small strip of ticks
// (🧱 Bricks:F-058-T02, on the row by F-045-T03), a link that opens the job's own page. A step that an agent outside NERV
// works on, or that nobody works on, shows none. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const JOB = 'f-001-t04-invented';
const WORDS = {
  en: { name: /^Open the job of Alpha:F-001-T04: 3 actions, 1 failed, 1 running$/ },
  it: { name: /^Apri il lavoro di Alpha:F-001-T04: 3 azioni, 1 non riuscita, 1 in corso$/ },
};

for (const language of /** @type {const} */ (['en', 'it']))
  test(`a running step's row shows its job's ticks and opens it (${language})`, { timeout: 180000 }, async () => {
    const started = new Date(Date.now() - 600_000).toISOString();
    const action = (/** @type {number} */ seq, /** @type {object} */ over) => ({
      seq,
      kind: 'read',
      title: 'Read src/invented.ts',
      start: started,
      end: started,
      foldKey: `read ${seq}`,
      ...over,
    });
    const actions = [
      action(1, {}),
      action(2, {
        kind: 'command',
        title: 'npm run build',
        result: { exitCode: 1 },
        details: { command: 'npm run build' },
      }),
      action(3, {
        kind: 'command',
        title: 'npm run typecheck',
        details: { command: 'npm run typecheck' },
        end: undefined,
      }),
    ];
    const job = (/** @type {string} */ jobId, /** @type {string} */ stepId, over = {}) => ({
      jobId,
      worktreeJob: jobId,
      repoId: 'alpha',
      agent: 'claude',
      model: null,
      stepId,
      started,
      state: 'running',
      ...over,
    });
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      setup: (store) =>
        void Object.assign(store, {
          codingJobList: async () => [
            job(JOB, 'F-001-T04'),
            job('outside', 'F-001-T05', { external: true }),
            job('over', 'F-001-T06', { state: 'completed', ended: started }),
          ],
          codingJobOutput: async (/** @type {string} */ id) =>
            id === JOB ? { text: '', offset: 0, truncated: false, done: false } : undefined,
          codingJobActions: async (/** @type {string} */ id, /** @type {number} */ after) =>
            id === JOB ? { actions: after ? [] : actions, cursor: 3, earlier: 0, more: false } : undefined,
        }),
    });
    const panel = `document.querySelector('[data-testid="rv-panel"]')`;
    const link = `${panel}.querySelector('[data-testid="gp-job"]')`;
    const name = `${link}.querySelector('[role="img"]')?.getAttribute('aria-label')`;
    try {
      await browser(async (b) => {
        const { evaluate, until, page, errors } = b;
        for (const width of [1440, 390]) {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 900,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
          await fixture.open(b);
          await evaluate(AXE_SOURCE);
          await evaluate(
            `document.querySelector('[data-testid="wg-river"] [data-batch-id="q1-b1"] button.bx-bb').click()`,
          );
          await until(`!!${panel} && !!${link}?.querySelector('bx-timeline-ticks')`, 15000);
          assert.equal(
            await evaluate(`${panel}.querySelectorAll('[data-testid="gp-job"]').length`),
            1,
            'one step has a job',
          );
          await until(`(${name} ?? '').includes('3')`, 10000);
          assert.match(await evaluate(name), WORDS[language].name);
          assert.equal(await evaluate(`${link}.getAttribute('href')`), `/coding/jobs/${JOB}`);
          const row = await evaluate(
            `(() => { const a = ${link}, li = a.closest('li'), c = li.querySelector('bx-step-card'); const r = (e) => e.getBoundingClientRect();
              return { step: li.textContent.includes('F-001-T04'), beside: r(a).left >= r(c).right - 1, inside: r(a).right <= r(li).right + 1, wide: r(a).width > 20 }; })()`,
          );
          assert.deepEqual(row, { step: true, beside: true, inside: true, wide: true }, `at ${width} px`);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="rv-panel"]')),
            { violations: [], undecided: [] },
            `axe at ${width}`,
          );
          assert.ok(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            `no sideways scroll at ${width} px`,
          );
          await evaluate(`${link}.click()`);
          await until(
            `location.pathname === '/coding/jobs/${JOB}' && !!document.querySelector('nerv-job-page')`,
            15000,
          );
        }
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      fixture.close();
    }
  });
