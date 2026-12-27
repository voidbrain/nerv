// @ts-check
// F-185-T21: the River and the Timeline show how many queues run an agent now, each queue's job and its wait reason,
// and draw a change as soon as the dashboard stream says one, in English and Italian (run `npm run build` first).
// Neutral invented data; no agent runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
/** Under the 30 s and 15 s the views read again by themselves. */
const SOON = 5000;
const WORDS = {
  en: {
    count: ['2 queues · 1 running now', '2 queues · 2 running now'],
    job: (/** @type {string} */ step, /** @type {string} */ runner) => `runs Alpha ${step} (${runner})`,
    wait: 'waits for disk space',
    plan: /plan|not read/i,
  },
  it: {
    count: ['2 code · 1 al lavoro ora', '2 code · 2 al lavoro ora'],
    job: (/** @type {string} */ step, /** @type {string} */ runner) => `esegue Alpha ${step} (${runner})`,
    wait: 'aspetta spazio sul disco',
    plan: /piano|previst|non lett/i,
  },
};

for (const language of /** @type {const} */ (['en', 'it']))
  test(`F-185-T21: the River and the Timeline follow the running queues at once (${language})`, async () => {
    const w = WORDS[language];
    const row = { batch: 1, wait: null, causes: [], since: null, action: null, noEnd: null };
    const works = (/** @type {number} */ queue, /** @type {string} */ step, /** @type {string} */ runner) => ({
      ...row,
      queue,
      state: 'working',
      job: { step: `alpha:${step}`, jobId: `job-${queue}`, runner },
    });
    const waits = { ...row, queue: 2, state: 'waiting', wait: w.wait, causes: ['disk'], since: null };
    /** @type {unknown[]} */
    let health = [works(1, 'F-001-T04', 'claude'), waits];
    const f = await riverMock({
      language,
      clock: CLOCK,
      night: false,
      later: false,
      setup: (/** @type {object} */ store) => Object.assign(store, { queueHealth: () => health }),
    });
    try {
      await browser(async (b) => {
        const { page, evaluate, until, errors } = b;
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1000,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await f.open(b);
        const text = (/** @type {string} */ at) =>
          `(document.querySelector('${at}')?.textContent ?? '').replace(/\\s+/g, ' ').trim()`;
        // What a press on a queue's state in its head opens; it stays open while the queue changes.
        const state = (/** @type {number} */ queue) =>
          `(document.querySelectorAll('[data-testid="wg-river"] .bx-rv-status-pop')[${queue - 1}]?.textContent ?? '')`;
        const press = (/** @type {number} */ queue) =>
          evaluate(`document.querySelectorAll('[data-testid="wg-river"] .bx-rv-status')[${queue - 1}].click()`);
        const says = (/** @type {string} */ what, /** @type {string} */ words, ms = SOON) =>
          until(`${what}.includes(${JSON.stringify(words)})`, ms);

        const plan = text('[data-testid="rv-run-plan"]');
        await says(plan, w.count[0]);
        assert.doesNotMatch(await evaluate(plan), w.plan, 'the count is no plan any more');
        await until(`document.querySelectorAll('[data-testid="wg-river"] .bx-rv-status').length === 2`, SOON);
        await press(1);
        await says(state(1), w.job('F-001-T04', 'claude'));
        await press(2);
        await says(state(2), w.wait);
        health = [works(1, 'F-001-T05', 'claude'), works(2, 'F-001-T14', 'antigravity')];
        await says(plan, w.count[1]);
        await says(state(2), w.job('F-001-T14', 'antigravity'));
        assert.equal(await evaluate(`${state(2)}.includes(${JSON.stringify(w.wait)})`), false);

        await evaluate(`document.querySelector('[data-testid="wg-view-timeline"] button').click()`);
        const planned = text('[data-testid="tl-planned"]');
        const rows = text('nerv-timeline nerv-queue-rows');
        await says(planned, w.count[1], 15000);
        assert.doesNotMatch(await evaluate(planned), w.plan);
        await says(rows, w.job('F-001-T14', 'antigravity'));
        health = [works(1, 'F-001-T05', 'claude'), waits];
        await says(planned, w.count[0]);
        await says(rows, w.wait);
        assert.deepEqual(errors, []);
      });
    } finally {
      f.close();
    }
  });
