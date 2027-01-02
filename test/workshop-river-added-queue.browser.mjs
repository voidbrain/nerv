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
  en: {
    save: 'waits for your Save: press Save in the River',
    next: 'asks for your approval next',
    waits: 'waits for your approval',
    noJob: 'no job runs',
  },
  it: {
    save: 'aspetta il tuo Salva: premi Salva nel River',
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
        assert.match(await text(next), new RegExp(w.save));
        assert.doesNotMatch(await text(next), new RegExp(`${w.next}|${w.waits}|${w.noJob}`));

        // A legacy proposed standing row still waits for Save and keeps the 1-job limit.
        kept?.db.exec(
          "INSERT INTO queue_standing(id, queue, runner, model, steps, state, created) VALUES('p', 3, 'claude', 'default', NULL, 'proposed', '2030-01-01')",
        );
        await fixture.open(b);
        await until(`!!${band('q3-p1')}?.closest('[data-zone="past"]')`, 10000);
        await until(`(${next}?.textContent ?? '').includes(${JSON.stringify(w.save)})`, 10000);
        assert.equal(await evaluate(`${next}.querySelectorAll('li[data-state]').length`), 1);
        assert.doesNotMatch(await text(next), new RegExp(`${w.waits}|${w.next}`));

        // An over batch that ran on its own card does not overwrite the next batch's 1-job limit.
        const frozen = kept?.queues().current(3)?.frozen ?? '2030-01-01T00:00:00Z';
        kept?.db
          .prepare(
            "INSERT INTO queue_grants(queue, batch, frozen, approval, state, steps, round, created) VALUES(3, 1, ?, 'ap-old', 'approved', '[]', 1, '2030-01-01')",
          )
          .run(frozen);
        await fixture.open(b);
        await until(`!!${band('q3-p1')}?.closest('[data-zone="past"]')`, 10000);
        assert.equal(await evaluate(`${next}.querySelectorAll('li[data-state]').length`), 1);
        assert.match(await text(next), new RegExp(w.save), 'nor is its card the next batch’s');
        // Nor does one the owner refused silence the next batch.
        kept?.db.exec("UPDATE queue_grants SET state = 'refused' WHERE queue = 3");
        await fixture.open(b);
        await until(`(${next}?.textContent ?? '').includes(${JSON.stringify(w.save)})`, 10000);
        kept?.db.exec('DELETE FROM queue_grants WHERE queue = 3');

        // Once the queue's end time has passed, the card promises neither a Save nor a start card.
        const run = /** @type {const} */ ({ runner: 'claude', model: 'default', start: 'now' });
        kept?.forecastSettings().save({
          queues: 3,
          hoursPerDay: 4,
          runs: [run, run, { ...run, until: { at: Date.now() - 60_000 } }],
        });
        await fixture.open(b);
        await until(`!!${band('q3-p1')}?.closest('[data-zone="past"]')`, 10000);
        assert.doesNotMatch(await text(next), new RegExp(`${w.save}|${w.next}|${w.waits}`));

        // opencode-local asks with a start card next, and says waits once that card is waiting.
        kept?.forecastSettings().save({
          queues: 3,
          hoursPerDay: 4,
          runs: [run, run, { runner: 'opencode-local', model: 'default', start: 'now', until: { steps: 1 } }],
        });
        await fixture.open(b);
        await until(`(${next}?.textContent ?? '').includes(${JSON.stringify(w.next)})`, 10000);
        assert.doesNotMatch(await text(next), new RegExp(`${w.save}|${w.waits}`));

        kept?.db
          .prepare(
            "INSERT INTO queue_grants(queue, batch, frozen, approval, state, steps, round, created) VALUES(3, 1, ?, 'ap-wait', 'proposed', '[]', 1, '2030-01-01')",
          )
          .run(frozen);
        await fixture.open(b);
        await until(`(${next}?.textContent ?? '').includes(${JSON.stringify(w.waits)})`, 10000);
        assert.doesNotMatch(await text(next), new RegExp(`${w.next}|${w.save}`));
      });
    } finally {
      fixture.close();
    }
  });
}

const LIMIT = {
  en: {
    draft: 'draft: starts after Save',
    head: 'jobs used up',
    stops: 'stops after this job',
    used: 'its jobs are used up: a Save in the River gives it new ones',
  },
  it: {
    draft: 'bozza: parte dopo Salva',
    head: 'job finiti',
    stops: 'si ferma dopo questo job',
    used: 'i suoi job sono finiti: un Salva nel River gliene dà di nuovi',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  // Review of #2577: with a limit of 1 job the frozen batch showed five steps to do, and the queue asked for more after it.
  test(
    `a frozen batch larger than its queue's limit shows the one job (${language})`,
    { timeout: 120000 },
    async () => {
      const w = LIMIT[language];
      /** @type {import('../src/store.ts').Store | undefined} */
      let kept;
      const fixture = await riverMock({
        language,
        clock: CLOCK,
        batches: [[21, 22, 23, 24, 25].map(id)],
        setup: (store) => {
          kept = store;
          const run = /** @type {const} */ ({ runner: 'claude', model: 'default', start: 'now' });
          store
            .forecastSettings()
            .save({ queues: 3, hoursPerDay: 4, runs: [run, run, { ...run, until: { steps: 1 } }] });
          Object.assign(store, { queueHealth: () => [] });
        },
      });
      const band = (/** @type {string} */ x) =>
        `document.querySelector('[data-testid="wg-river"] [data-batch-id="${x}"]')`;
      try {
        await browser(async (b) => {
          const { evaluate, until } = b;
          const states = () =>
            evaluate(`[...${band('q3-b1')}.querySelectorAll('li[data-state]')].map((x) => x.dataset.state)`);
          await fixture.open(b);
          await until(`(${band('q3-b1')}?.textContent ?? '').includes(${JSON.stringify(w.stops)})`, 10000);
          assert.deepEqual(await states(), ['todo']);
          assert.equal(await evaluate(`!!${band('q3-b2')}`), false, 'nothing is planned after it');
          // The other four stay the queue's, nowhere as free. While it has a job left no Save is offered, so no draft asks
          // for one (F-185-T61); with its jobs used up they are the draft of what a Save starts.
          const four = ['T22', 'T23', 'T24', 'T25'];
          const listed = () =>
            evaluate(
              `${JSON.stringify(four)}.filter((x) => [...document.querySelectorAll('[data-testid="wg-river"] *')].some((e) => !e.closest('[data-batch-id="q3-draft"]') && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.includes(x))))`,
            );
          const drafted = () =>
            evaluate(
              `[${band('q3-draft')}.textContent.includes(${JSON.stringify(w.draft)}), ...[...${band('q3-draft')}.querySelectorAll('li button')].map((x) => x.title.match(/T\\d\\d/)?.[0])]`,
            );
          const drafts = [true, ...four];
          assert.deepEqual(await listed(), []);
          assert.equal(await evaluate(`!!${band('q3-draft')}`), false, 'no draft while a job is left');

          // The one job ran and its step is done.
          const store = /** @type {import('../src/store.ts').Store} */ (kept);
          store.db.exec(
            "INSERT INTO queue_standing(id, queue, runner, model, steps, state, created) VALUES('g', 3, 'claude', 'default', 1, 'ended', '2030-01-01')",
          );
          store.db
            .prepare(
              "INSERT INTO queue_jobs(queue, batch, step, job_id, runner, model, state, started, round, grant_id) VALUES(3, 1, ?, 'j', 'claude', 'default', 'ended', '2030-01-01', 1, 'g')",
            )
            .run(id(21));
          store.queues().progress(3, id(21), { state: 'done', pr: 7 });
          // The supervisor says so, and the River offers the Save.
          const used = {
            ...{ queue: 3, state: 'waiting', batch: 1, wait: null, causes: ['approval-limit'], noEnd: null },
            ...{ since: null, action: null, standing: 'g', agent: 'claude' },
          };
          Object.assign(store, { queueHealth: () => [used] });
          await fixture.open(b);
          await until(`(${band('q3-b1')}?.textContent ?? '').includes(${JSON.stringify(w.used)})`, 10000);
          assert.deepEqual(await states(), ['done']);
          const text = await evaluate(`${band('q3-b1')}.textContent`);
          const { save, next, noJob } = WORDS[language];
          assert.doesNotMatch(text, new RegExp(`${save}|${next}|${noJob}`));
          assert.equal(await evaluate(`!!${band('q3-b2')}`), false);
          assert.deepEqual(await listed(), []);
          assert.deepEqual(await drafted(), drafts);

          // The next batch, frozen before the queue got more jobs: none of it will run, and the queue's head says why.
          store.queues().progress(3, id(22), { state: 'done', pr: 8 });
          for (const n of [23, 24, 25]) store.queues().progress(3, id(n), { state: 'done' });
          store.queues().sweep(3, 'skipped', 'invented');
          store.queues().report(3, 'Landed\nnone\nFailed\nnone\nWaiting on the owner\nnone\nNext batch\nnone');
          store.queues().freeze(3, [26, 27].map(id));
          await fixture.open(b);
          await until(
            `(document.querySelector('[data-testid="wg-river"]')?.textContent ?? '').includes(${JSON.stringify(w.head)})`,
            10000,
          );
          assert.equal(await evaluate(`!!${band('q3-b1')}`), false);
        });
      } finally {
        fixture.close();
      }
    },
  );
}
