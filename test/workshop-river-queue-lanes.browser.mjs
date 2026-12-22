// @ts-check
// B-435-T02: the River's queue lanes match `nerv queue N` (seen 2026-12-16 on NERV-01: "B·1 Running 1/5 done" for a
// batch its queue had closed with 4 steps skipped, "A·1" for batch 22, a bare "from B·17", "done · next", a tick's
// hover naming another repository's train, "Run · 3 queues in parallel" with queue C stopped). On the mock suite's
// live-shaped fixture (test/fixtures/river-mock.mjs) with three queues: queue A closed its batch 1 and runs batch 2 (one
// step done, three skipped, one carried from batch 1) with no job on it; queue B closed its batch 1; queue C is stopped.
// Italian and English; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock, stackAll } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const id = (/** @type {number} */ n) => `alpha:F-001-T${String(n).padStart(2, '0')}`;

const WORDS = {
  en: {
    waiting: 'waiting',
    noJob: 'no job runs',
    count: '1 done, 3 skipped of 5',
    carried: 'carried from Q-01·1',
    card: 'skipped in Q-01·1: waits on a design',
    next: 'next',
    queues: '2 queues in parallel',
  },
  it: {
    waiting: 'in attesa',
    noJob: 'nessun job in corso',
    count: '1 fatti, 3 saltati di 5',
    carried: 'portato da Q-01·1',
    card: 'saltato in Q-01·1: waits on a design',
    next: 'il prossimo',
    queues: '2 code in parallelo',
  },
};

/** @param {import('../src/store.ts').Store} store */
function setup(store) {
  const q = store.queues();
  const report = 'Landed: see the steps\nFailed: none\nWaiting on the owner: none\nNext batch: next';
  store.forecastSettings().save({
    queues: 3,
    hoursPerDay: 4,
    runs: [
      { runner: 'claude', model: 'default', start: 'now' },
      { runner: 'antigravity', model: 'default', start: 'now' },
      { runner: 'claude', model: 'default', start: 'now' },
    ],
  });
  q.setControl(3, 'stopped');
  // Queue A: batch 1 (T01 to T03 done) skips the rest and closes; batch 2 does T21, skips three, carries T05.
  for (let n = 4; n <= 10; n++)
    q.progress(1, id(n), { state: 'skipped', note: n === 5 ? 'waits on a design' : 'later' });
  q.sweep(1, 'done', 'blocked steps skipped');
  q.report(1, report);
  q.freeze(1, [id(21), id(22), id(23), id(24), id(5)]);
  q.progress(1, id(21), { state: 'done', pr: 9 });
  for (const n of [22, 23, 24]) q.progress(1, id(n), { state: 'skipped', note: `needs part ${n}` });
  // Queue B: batch 1 does T11, skips the rest and closes.
  q.progress(2, id(11), { state: 'done', pr: 10 });
  for (let n = 12; n <= 20; n++) q.progress(2, id(n), { state: 'skipped', note: 'blocked' });
  q.sweep(2, 'done', 'blocked steps skipped');
  q.report(2, report);
}

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the River's queue lanes match the queues (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const fixture = await riverMock({ language, clock: CLOCK, setup });
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    const band = (/** @type {string} */ batch) => `${river}.querySelector('[data-batch-id="${batch}"]')`;
    try {
      await browser(async (b) => {
        const { evaluate, until } = b;
        await fixture.open(b);
        // F-238-T04: the older past shows once the reader scrolls up to it.
        await fixture.openPast(b);
        const a = band('q1-b1');
        // The store's batches arrive after the first draw: wait for queue A's kept batch (T22 skipped, T05 carried).
        await until(`/Q-01·2/.test(${a}?.textContent.replace(/\\s/g, ' ') ?? '')`, 10000);
        await stackAll({ evaluate, until });
        await until(`/T22.*T05/.test(${a}?.textContent ?? '')`, 10000);
        const text = (/** @type {string} */ el) => evaluate(`${el}.textContent.replace(/\\s+/g, ' ').trim()`);
        // The queue's own batch number, Waiting with its reason while no job runs.
        assert.equal(await text(`${a}.querySelector('.bx-bb-label')`), 'Q-01·2');
        assert.equal(await text(`${a}.querySelector('bx-badge')`), w.waiting);
        // Skipped steps are counted as skipped.
        assert.match(await text(`${a}.querySelector('.bx-bb-meta')`), new RegExp(w.count));
        // The carried step's card says where it was skipped and why.
        assert.match(await text(a), new RegExp(w.card));
        // Queue B's closed batch left its lane for the past; its next batch is its batch 2.
        await until(`!!${river}.querySelector('[data-zone="past"] [data-batch-id="q2-p1"]')`, 10000);
        assert.equal(await text(`${band('q2-p1')}.querySelector('.bx-bb-label')`), 'Q-02·1');
        assert.equal(await text(`${band('q2-b1')}.querySelector('.bx-bb-label')`), 'Q-02·2');
        assert.doesNotMatch(await text(`${band('q2-b1')}.querySelector('bx-badge')`), /Running|In corso/);
        // Folded, each tick draws its state; a skipped one is drawn skipped and the carried one says why.
        await evaluate(`${river}.querySelector('[data-batch-id="q1-b1"] .bx-bb-stack-toggle').click()`);
        await until(`${a}.querySelectorAll('li[data-state="skipped"]').length === 3`, 10000);
        // A stacked band draws no note since 🧱 Bricks 0.37.0 (F-033-T30): folded, the note says why it waits.
        const note = await text(`${a}.querySelector('.bx-bb-note')`);
        assert.match(note, new RegExp(w.noJob));
        // The next-step line names the carried open step, never a skipped one.
        assert.doesNotMatch(note, /T2[234]/);
        assert.match(note, /T05/);
        assert.match(await text(`${a}.querySelector('.bx-bb-meta')`), new RegExp(w.count));
        const carried = `[...${a}.querySelectorAll('.bx-bb-tick')].find((t) => t.getAttribute('aria-label').includes(', ${w.carried}'))`;
        assert.ok(await evaluate(`!!${carried}`), 'a tick names the batch its step was carried from');
        // A tick's hover names its own step, or nothing: never another step's or a train's words.
        const hovers = await evaluate(
          `[...${a}.querySelectorAll('li')].map((li) => [li.querySelector('.bx-bb-tick')?.getAttribute('aria-label') ?? '', li.closest('[title]')?.getAttribute('title') ?? null])`,
        );
        assert.equal(hovers.length, 5);
        for (const [name, title] of hovers) {
          const step = /F-001-T\d\d/.exec(name)?.[0];
          assert.ok(step, name);
          if (title !== null) assert.match(title, new RegExp(step), `${name}: ${title}`);
        }
        // The batch panel: a done step never reads next; the header counts only the queues not stopped.
        await evaluate(`${a}.querySelector('button.bx-bb').click()`);
        await until(`!!document.querySelector('[data-testid="rv-panel"]')`, 5000);
        const done = await evaluate(
          `[...document.querySelectorAll('[data-testid="rv-panel"] li')].map((li) => li.textContent.replace(/\\s+/g, ' ')).find((x) => /T21/.test(x))`,
        );
        assert.ok(done, 'T21 in the panel');
        assert.doesNotMatch(done, new RegExp(`\\b${w.next}\\b`));
        assert.match(await text(`document.querySelector('[data-testid="rv-panel"]')`), /Q-01·2/);
        assert.match(await text(`document.querySelector('[data-testid="rv-run-line"]')`), new RegExp(w.queues));

        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
          { violations: [], undecided: [] },
        );
      });
    } finally {
      fixture.close();
    }
  });
}

// Review of #1878: an agent that said it runs queue A's batch (`nerv queue 1 start`) and has not ended keeps the batch
// Running between its steps, after it marks one done and before it starts the next.
test('an agent not ended keeps its batch Running between steps', { timeout: 180000 }, async () => {
  const fixture = await riverMock({
    language: 'en',
    clock: CLOCK,
    setup: (store) => {
      setup(store);
      store.queues().start(1, id(21), 'claude');
    },
  });
  const a = `document.querySelector('[data-testid="wg-river"] [data-batch-id="q1-b1"]')`;
  try {
    await browser(async (b) => {
      const { evaluate, until } = b;
      await fixture.open(b);
      await until(`/Q-01·2/.test(${a}?.textContent ?? '')`, 10000);
      await stackAll({ evaluate, until });
      await until(`/T22.*T05/.test(${a}?.textContent ?? '')`, 10000);
      assert.equal(await evaluate(`${a}.querySelector('bx-badge').textContent.trim()`), 'Running');
      assert.doesNotMatch(await evaluate(`${a}.querySelector('.bx-bb-note')?.textContent ?? ''`), /no job runs/);
    });
  } finally {
    fixture.close();
  }
});
