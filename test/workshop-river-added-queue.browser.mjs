// @ts-check
// B-602: a queue added again with a limit of 1 job, whose batch from before has nothing left to do: that batch stands in
// the past with its skipped steps skipped, the next one holds one step and says that the queue needs the owner's
// approval. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const id = (/** @type {number} */ n) => `alpha:F-001-T${n}`;
const WORDS = {
  en: { next: 'asks for your approval next', waits: 'waits for your approval', noJob: 'no job runs' },
  it: {
    next: 'sta per chiedere la tua approvazione',
    waits: 'aspetta la tua approvazione',
    noJob: 'nessun job in corso',
  },
};

/** @param {import('../src/store.ts').Store} store */
function setup(store) {
  for (const n of [21, 22, 23]) store.queues().progress(3, id(n), { state: 'skipped', note: 'later' });
  const run = /** @type {const} */ ({ runner: 'claude', model: 'default', start: 'now' });
  store.forecastSettings().save({ queues: 3, hoursPerDay: 4, runs: [run, run, { ...run, until: { steps: 1 } }] });
  // A supervisor runs, and has said nothing of the queue yet.
  Object.assign(store, { queueHealth: () => [] });
}

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a queue added again starts from its next batch (${language})`, { timeout: 120000 }, async () => {
    const w = WORDS[language];
    /** @type {import('../src/store.ts').Store | undefined} */
    let kept;
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      batches: [[21, 22, 23, 24, 25].map(id)],
      implemented: [21, 24, 25],
      setup: (store) => setup((kept = store)),
    });
    const band = (/** @type {string} */ x) =>
      `document.querySelector('[data-testid="wg-river"] [data-batch-id="${x}"]')`;
    try {
      await browser(async (b) => {
        const { evaluate, until } = b;
        const text = (/** @type {string} */ el) => evaluate(`${el}?.textContent.replace(/\\s+/g, ' ').trim() ?? ''`);
        await fixture.open(b);
        await until(`!!${band('q3-p1')}?.closest('[data-zone="past"]')`, 10000);
        assert.deepEqual(
          await evaluate(`[...${band('q3-p1')}.querySelectorAll('li[data-state]')].map((x) => x.dataset.state)`),
          ['skipped', 'skipped', 'skipped', 'done', 'done'],
        );
        const next = band('q3-b1');
        assert.equal(await text(`${next}.querySelector('.bx-bb-label')`), 'Q-03·2');
        assert.equal(await evaluate(`${next}.querySelectorAll('li[data-state]').length`), 1);
        assert.equal(await evaluate(`!!${band('q3-b2')}`), false, 'the limit is one job');
        assert.match(await text(next), new RegExp(w.next));
        assert.doesNotMatch(await text(next), new RegExp(w.noJob));

        kept
          ?.queues()
          .grants.proposeStanding(3, { runner: 'claude', model: 'default', until: null, steps: 1 }, new Date());
        await fixture.open(b);
        await until(`(${next}?.textContent ?? '').includes(${JSON.stringify(w.waits)})`, 10000);
        assert.doesNotMatch(await text(next), new RegExp(w.next));
      });
    } finally {
      fixture.close();
    }
  });
}
