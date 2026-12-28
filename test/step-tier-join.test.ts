// F-185-T25 across the join: the tier the index gives, the owner's saved queue, the batch's start under that Save and
// the model the job is started with. The real store, ledger, Save and supervisor; only the job is faked. Invented data.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import type { RunnerChoice } from '../src/queue-runs.ts';
import { startQueueStep, type StartBatchCard } from '../src/queue-start.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { provideModelLists } from '../src/runner-models.ts';
import { tierTop, type StepTier } from '../src/step-tier.ts';
import { Store } from '../src/store.ts';

const id = (n: number) => `alpha:F-001-T0${n}`;
const NOW = new Date('2030-01-08T09:00:00.000Z');
const ends: (() => void)[] = [];
afterEach(() => {
  ends.splice(0).forEach((end) => end());
  provideModelLists(() => ({}));
});

/** Queue 1, saved by the owner on `choice`, with one batch: a step for each of `tiers` (undefined: it has none). */
function queue(
  tiers: (StepTier | undefined)[],
  choice: RunnerChoice = { runner: 'claude', model: 'default' },
  /** The strongest model the page's words named beside Save; null: a page that said nothing of tiers. */
  told: string | null = choice.model === 'default' ? tierTop(choice.runner) : null,
  skipped: readonly number[] = [],
) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-step-tier-'));
  const store = new Store(join(dir, 'nerv.db'));
  ends.push(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.queueNow = () => NOW;
  const nodes = tiers.map(
    (tier, i) =>
      ({
        id: id(i + 1),
        repo: 'alpha',
        stepId: `F-001-T0${i + 1}`,
        kind: 'step',
        title: `Invented step ${i + 1}`,
        lane: 'agent',
        state: 'available',
        status: 'planned',
        remainingHours: 1,
        dependsOn: [],
        category: 'code',
        placement: i,
        prs: [],
        claim: null,
        block: null,
        ownerKind: null,
        ...(tier ? { tier } : {}),
      }) as unknown as WorkGraphNode,
  );
  const queues = store.queues();
  queues.freeze(
    1,
    nodes.map((n) => n.id),
    NOW,
  );
  const { queues: n, runs, ...rest } = store.forecastSettings().get();
  store.saveQueueSetting(
    {
      queues: 1,
      runs: [{ ...choice, start: 'now', queue: 1 }],
      seen: { ...rest, ...(n ? { queues: n } : {}), ...(runs?.length ? { runs } : {}) },
      save: [],
      ...(told === null ? {} : { told: [{ queue: 1, model: told }] }),
    },
    'page',
  );
  for (const n of skipped) queues.progress(1, id(n), { state: 'skipped', note: 'invented' }, NOW);
  const started: { step: string; model: string | undefined }[] = [];
  const supervisor = new QueueSupervisor({
    db: store.db,
    settings: () => store.forecastSettings().get(),
    nodes: async () => nodes,
    repos: () => ['alpha'],
    queueRunner: () => ({ runner: 'claude', model: 'default' }),
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: (a) =>
      (store.db.prepare('SELECT decision, expires FROM approvals WHERE id = ?').get(a) as
        { decision: string | null; expires: string } | undefined) ?? null,
    act: async () => assert.fail('no card is made'),
    startStep: async (p) => {
      const start = (input: { stepId?: string; model?: string }) => ({
        jobId: `job-${started.push({ step: `alpha:${input.stepId}`, model: input.model })}`,
      });
      return startQueueStep({ db: store.db, grants: queues.grants, queues, count: 1, start }, p);
    },
    coverBatch: async (p) => store.queueCoverBatch(p),
    now: () => NOW,
  });
  const cards = () =>
    (
      store.db.prepare("SELECT x.args FROM actions x WHERE x.tool = 'queue.start_batch' ORDER BY x.rowid").all() as {
        args: string;
      }[]
    ).map((r) => JSON.parse(r.args) as StartBatchCard);
  return { store, queues, nodes, supervisor, started, cards };
}

describe('F-185-T25 a batch runs on its highest tier', () => {
  it('starts each step that has a tier on the strongest one’s model, under the owner’s Save', async () => {
    const h = queue(['small', 'strong']);
    await h.supervisor.tick();
    assert.deepEqual(h.started, [{ step: id(1), model: 'claude-opus-5-6' }]);
    assert.deepEqual(
      h.cards()[0]!.steps.map((s) => [s.model, s.tier]),
      [
        ['claude-opus-5-6', 'strong'],
        ['claude-opus-5-6', 'strong'],
      ],
    );
    // The Save still covers that job's pull request.
    const push = { branch: 'coding/job-1', worktreePath: '/invented/alpha.worktrees/job-job-1' };
    assert.ok(h.queues.grants.pushCover('job-1', push, () => '/invented/alpha'));
    // The next pass keeps the Save: nothing in the owner's setting changed.
    await h.supervisor.tick();
    assert.equal(h.queues.grants.standing(1)!.state, 'approved');
    assert.equal(h.store.forecastSettings().get().runs![0]!.model, 'default', 'and the setting is as he left it');
  });

  it('a batch with no tier starts as before: no model named, the same card', async () => {
    const h = queue([undefined, undefined]);
    await h.supervisor.tick();
    assert.deepEqual(h.started, [{ step: id(1), model: undefined }]);
    assert.deepEqual(h.cards()[0]!.steps, [
      { step: id(1), repo: 'alpha', runner: 'claude', model: 'default' },
      { step: id(2), repo: 'alpha', runner: 'claude', model: 'default' },
    ]);
  });

  it('a step without a tier in such a batch stays on the queue’s default', async () => {
    const h = queue([undefined, 'strong']);
    await h.supervisor.tick();
    assert.deepEqual(h.started, [{ step: id(1), model: undefined }]);
    assert.deepEqual(
      h.cards()[0]!.steps.map((s) => s.model),
      ['default', 'claude-opus-5-6'],
    );
  });

  it('the model the owner chose for the queue wins, whatever the tier', async () => {
    const h = queue(['strong'], { runner: 'claude', model: 'claude-haiku-5-5' });
    await h.supervisor.tick();
    assert.deepEqual(h.started, [{ step: id(1), model: 'claude-haiku-5-5' }]);
    assert.equal(h.cards()[0]!.steps[0]!.tier, undefined);
  });

  it('codex has its own names', async () => {
    const h = queue(['strong'], { runner: 'codex', model: 'default' });
    await h.supervisor.tick();
    assert.deepEqual(h.started, [{ step: id(1), model: 'gpt-6-luna' }]);
  });

  const listed = (name: string, lifecycle: 'active' | 'retired') => ({
    id: name,
    name,
    line: 'invented',
    lifecycle,
    retiresAt: null,
    createdAt: '2030-01-01T00:00:00Z',
    effort: null,
    maxInputTokens: null,
    maxTokens: null,
  });
  const retireOpus = () =>
    provideModelLists(() => ({
      claude: {
        at: '2030-01-01T00:00:00Z',
        models: [listed('claude-sonnet-5-5', 'active'), listed('claude-opus-5-6', 'retired')],
        seen: [],
      },
    }));

  it('a retired name runs the agent’s default, and the start says so', async () => {
    const h = queue(['strong']);
    retireOpus();
    await h.supervisor.tick();
    assert.deepEqual(h.started, [{ step: id(1), model: undefined }]);
    assert.match(
      h.supervisor.status()[0]!.tierNote ?? '',
      /claude has no current model for the strong tier, so its default runs/,
    );
  });

  it('a name that retires after the start card falls back at the next step, and the job row carries what ran', async () => {
    const h = queue(['strong', 'strong']);
    await h.supervisor.tick();
    h.queues.grants.endJob('job-1', 'ended', 'done', NOW);
    h.queues.progress(1, id(1), { state: 'done', pr: 7 }, NOW);
    retireOpus();
    await h.supervisor.tick();
    assert.deepEqual(h.started, [
      { step: id(1), model: 'claude-opus-5-6' },
      { step: id(2), model: undefined },
    ]);
    const jobs = h.queues.grants.jobs(1, h.queues.current(1)!.batch);
    assert.deepEqual(
      jobs.map((j) => j.model),
      ['claude-opus-5-6', 'default'],
    );
    assert.match(h.supervisor.status()[0]!.tierNote ?? '', /no current model for the strong tier/);
    const push = { branch: 'coding/job-2', worktreePath: '/invented/alpha.worktrees/job-job-2' };
    assert.ok(h.queues.grants.pushCover('job-2', push, () => '/invented/alpha'));
  });

  it('a Save made without the words about tiers starts the default, and says how to change that', async () => {
    const h = queue(['strong'], undefined, null);
    await h.supervisor.tick();
    assert.deepEqual(h.started, [{ step: id(1), model: undefined }]);
    assert.match(h.supervisor.status()[0]!.tierNote ?? '', /your last Save did not say that a step's tier picks/);
  });

  it('a Save that named a weaker model covers no stronger one', async () => {
    const h = queue(['strong'], undefined, 'claude-sonnet-5-5');
    await h.supervisor.tick();
    assert.deepEqual(h.started, [{ step: id(1), model: undefined }]);
  });

  it('a Save of the same setting that says the words covers the tiers from then on', async () => {
    const h = queue(['strong'], undefined, null);
    const { queues, runs } = h.store.forecastSettings().get();
    const again = { queues: queues!, runs: runs!, seen: { queues, runs }, save: [] };
    h.store.saveQueueSetting({ ...again, told: [{ queue: 1, model: 'claude-opus-5-6' }] }, 'page');
    await h.supervisor.tick();
    assert.deepEqual(h.started, [{ step: id(1), model: 'claude-opus-5-6' }]);
  });

  it('a skipped step’s tier does not choose for the others', async () => {
    const h = queue(['strong', 'small'], undefined, undefined, [1]);
    await h.supervisor.tick();
    assert.deepEqual(h.started, [{ step: id(2), model: 'claude-haiku-5-5' }]);
  });
});
