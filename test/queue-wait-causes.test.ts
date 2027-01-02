// F-256-T18: every wait of a queue has its cause, so an ordinary one never says that an update broke something. The
// whole chain: the supervisor's own pass, its health page, and what the updater then does. Fake clock, invented steps.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import type { JobEnd } from '../src/queue-grants.ts';
import type { QueueCause } from '../src/queue-idle.ts';
import { DEFAULT_QUEUE_RUNNER, type QueueRun } from '../src/queue-runs.ts';
import { approveStartBatch, type StartBatchCard } from '../src/queue-start.ts';
import type { QueueStatus } from '../src/queue-status.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor, type QueueSupervisorDeps } from '../src/queue-supervisor.ts';
import type { AllowanceSnapshot } from '../src/usage-allowance.ts';
import { afterUpdate } from './fixtures/nerv-pages.ts';

const STEP = 'alpha:F-001-T01';
const BACK = '2030-01-08T14:00:00.000Z';
const node = (id: string): WorkGraphNode =>
  ({
    id,
    repo: 'alpha',
    stepId: id.split(':')[1]!,
    kind: 'step',
    title: `Invented ${id}`,
    state: 'available',
    status: 'planned',
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    runner: null,
    placement: null,
  }) as unknown as WorkGraphNode;

function world(more: Partial<QueueSupervisorDeps> = {}, runs: QueueRun[] = []) {
  const db = new DatabaseSync(':memory:');
  const queues = new QueueStore(db);
  const settings = { queues: 1, runs };
  const at = { now: new Date('2030-01-08T09:00:00.000Z') };
  const cards: StartBatchCard[] = [];
  const decided = new Map<string, string | null>();
  const supervisor = new QueueSupervisor({
    db,
    settings: () => settings,
    nodes: async () => [node(STEP)],
    repos: () => ['alpha'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: (id) => ({ decision: decided.get(id) ?? null, expires: '2030-01-09T00:00:00.000Z' }),
    act: async ({ args }) => {
      cards.push(args as unknown as StartBatchCard);
      return { approvalId: `ap-${cards.length}`, outcome: 'approval', reason: 'the owner decides' };
    },
    startStep: async (p) => {
      const entry = cards[0]!.steps.find((s) => s.step === p.step)!;
      const { round } = queues.grants.get(p.queue, p.batch)!;
      const claim = queues.grants.claimJob({ ...p, runner: entry.runner, model: entry.model, round });
      queues.grants.setJobId(claim, 'job-1');
      return { state: 'running', jobId: 'job-1' };
    },
    now: () => at.now,
    ...more,
  });
  const look = async (): Promise<QueueStatus> => {
    await supervisor.tick();
    return supervisor.status()[0]!;
  };
  /** The one step runs, and its job ends as said. */
  const failed = async (reason: string, end: JobEnd) => {
    queues.freeze(1, [STEP]);
    await look();
    approveStartBatch(
      { grants: queues.grants, queues, count: 1 },
      cards[0] as unknown as Record<string, unknown>,
      'ap-1',
    );
    assert.ok((await look()).job);
    queues.grants.endJob('job-1', 'failed', reason, at.now, end);
    await look();
    return look();
  };
  return { queues, settings, cards, at, decided, look, failed };
}

const approve = ({ queues, cards }: ReturnType<typeof world>) =>
  approveStartBatch(
    { grants: queues.grants, queues, count: 1 },
    cards[0] as unknown as Record<string, unknown>,
    'ap-1',
  );
const frozen = (more: Partial<QueueSupervisorDeps> = {}) => {
  const w = world(more);
  w.queues.freeze(1, [STEP]);
  return w;
};
const used = (provider: string, usedPercent: number): AllowanceSnapshot => ({
  provider,
  observedAt: '2030-01-08T09:00:00.000Z',
  buckets: [{ bucket: 'five_hour', usedPercent, windowMinutes: 300, resetsAt: BACK }],
});

for (const [name, reason, end, more, cause, updater] of [
  ["the provider's reset", 'usage limit reached', { cause: 'quota', resetAt: BACK }, {}, 'limit', []],
  ['a session that goes on by itself', 'limit', { cause: 'session-resume', resetAt: BACK }, {}, 'limit', []],
  ["the day's credit", 'credit', { cause: 'day-credit' }, { creditBackAt: () => BACK }, 'credit', []],
  ['a limit whose end nobody knows', 'usage limit reached', { cause: 'quota' }, {}, 'run-stopped', []],
  ['an agent that is signed out', 'not logged in', { cause: 'signed-out' }, {}, 'signed-out', []],
  ['a run that could not start', 'claude is not installed', { cause: 'runner-missing' }, {}, 'run-failed', ['back a']],
] as [string, string, JobEnd, Partial<QueueSupervisorDeps>, QueueCause, string[]][])
  test(`F-256-T18: a queue that waits for ${name} after an update: ${updater.length ? 'the update goes back' : 'the update stays'}`, async () => {
    const w = world(more);
    const st = await w.failed(reason, end);
    assert.ok(st.wait);
    assert.deepEqual(st.causes, [cause]);
    assert.deepEqual(await afterUpdate(st.causes), updater);
  });

test('F-256-T18: a declined offer of another agent waits for the same reset', async () => {
  const seen = [used('claude', 10), used('codex', 5)];
  const w = world({ allowances: () => seen });
  await w.failed('usage limit reached', { cause: 'quota', resetAt: BACK });
  assert.equal(w.cards.length, 2, 'the offer');
  w.decided.set('ap-2', 'reject');
  await w.look();
  const st = await w.look();
  assert.match(st.wait!, /waits for the provider's reset/);
  assert.deepEqual([st.causes, await afterUpdate(st.causes)], [['limit'], []]);
});

const until: QueueRun = {
  start: 'now',
  runner: 'opencode-local',
  model: 'invented',
  until: { at: Date.parse('2030-01-08T08:00:00Z') },
};
for (const [name, cause, make] of [
  ['no batch', 'no-work', () => world()],
  [
    'a batch that is done',
    'no-work',
    () => {
      const w = frozen();
      w.queues.progress(1, STEP, { state: 'done' }, w.at.now);
      return w;
    },
  ],
  [
    'an agent outside NERV',
    'outside-agent',
    () => {
      const w = frozen();
      w.queues.start(1, STEP, 'claude', w.at.now);
      return w;
    },
  ],
  [
    'a queue above the number',
    'above',
    () => {
      const w = frozen();
      w.settings.queues = 0;
      return w;
    },
  ],
  [
    "the owner's Pause",
    'paused',
    () => {
      const w = frozen();
      w.queues.setControl(1, 'paused', w.at.now);
      return w;
    },
  ],
  [
    'the end of its run',
    'run-over',
    () => {
      const w = world({ localModel: () => 'invented' }, [until]);
      w.queues.freeze(1, [STEP]);
      return w;
    },
  ],
  ['a repository that NERV does not know', 'not-set-up', () => frozen({ repos: () => [] })],
  ['a card he declined', 'declined', () => frozen({ approval: () => ({ decision: 'reject', expires: BACK }) })],
] as [string, QueueCause, () => ReturnType<typeof world>][])
  test(`F-256-T18: the wait for ${name} has its own cause, and leaves an update alone`, async () => {
    const w = make();
    await w.look();
    if (cause === 'not-set-up') approve(w);
    const st = await w.look();
    assert.ok(st.wait);
    assert.deepEqual(st.causes, [cause], st.wait);
    assert.deepEqual(await afterUpdate(st.causes), []);
  });

test('F-185-T66: a wait for the Mac says the load of its last look with its time, and when that is old', async () => {
  const look = (at: string) => frozen({ timeZone: () => 'UTC', overload: () => ({ load: 3.24, cores: 2, at }) });
  const fresh = await look('2030-01-08T08:59:00.000Z').look();
  assert.match(fresh.wait!, /its load was 3\.2 on 2 cores at 08:59$/);
  assert.deepEqual(fresh.causes, ['load']);
  const old = await look('2030-01-08T08:55:00.000Z').look();
  assert.match(old.wait!, /its load was 3\.2 on 2 cores at 08:55 \(older than 2 minutes\)$/);
});

/** No wait without a cause compiles: these lines are errors, or `npm run typecheck` fails. */
export function noWaitWithoutCause(st: QueueStatus): QueueStatus {
  // @ts-expect-error the words alone
  st.wait = 'waits for something';
  // @ts-expect-error causes alone
  st.causes = [];
  // @ts-expect-error a status made with words and no cause
  const made: QueueStatus = { ...st, wait: 'waits for something', causes: [] };
  return made;
}
