// F-185-T69: a step whose task says "worker": "session" is never frozen into a batch nor started by a queue, and a
// step without the field goes as before. (Kept apart from queue-supervisor.test.ts, whose size may only get shorter.)
// Invented steps.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { riverPlan, riverPool } from '../src/batch-river.ts';
import { agentCanStart, readWorkGraphAnswer, type WorkGraphNode } from '../src/live-index.ts';
import { explained } from '../src/queue-idle.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { approveStartBatch } from '../src/queue-start.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor, type QueueSupervisorDeps } from '../src/queue-supervisor.ts';
import { generateQueue } from '../src/generated-queue.ts';
import { freezeBatch, nextInQueue } from '../src/queues.ts';
import { stateWords } from '../src/river-draft.ts';
import { messages } from '../web/src/i18n.ts';

const node = (id: string, extra: Partial<WorkGraphNode> = {}): WorkGraphNode =>
  ({
    id,
    repo: id.split(':')[0]!,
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
    agentReady: true,
    block: null,
    ...extra,
  }) as unknown as WorkGraphNode;

const SESSION = 'alpha:F-001-T01';
const QUEUE = 'alpha:F-001-T02';

describe('F-185-T69 a step for a session is left out of a queue', () => {
  const forSession = node(SESSION, { worker: 'session' });
  const forQueue = node(QUEUE);

  it('a batch takes the step for a queue and never freezes the step for a session', () => {
    assert.deepEqual(freezeBatch([forSession, forQueue], { taken: new Set() }), [QUEUE]);
  });

  it('a frozen step for a session is never the next one; a step without the field starts as before', () => {
    const next = nextInQueue(1, [forSession, forQueue], { batches: new Map([[1, [SESSION, QUEUE]]]) });
    assert.equal(next.step, QUEUE);
    assert.deepEqual(next.skipped, [{ step: SESSION, kind: 'session' }]);
    assert.equal(nextInQueue(1, [forQueue], { batches: new Map([[1, [QUEUE]]]) }).step, QUEUE);
  });

  it('the step is not ready whatever the index says of it', () => {
    assert.equal(agentCanStart(forSession), false);
    assert.equal(agentCanStart(forQueue), true);
  });

  it('the live index says which step only a session does; any other word, or none, is a step as before', () => {
    const read = (worker?: unknown) =>
      readWorkGraphAnswer({ version: 1, nodes: [{ ...forQueue, worker }], edges: [], repos: [] }).nodes[0]!.worker;
    assert.equal(read('session'), 'session');
    for (const other of [undefined, 'job', true]) assert.equal(read(other), null);
  });

  it('no batch the River plans holds it, now or later, its prerequisites done or not', () => {
    const later = node('alpha:F-001-T03', { worker: 'session', state: 'locked', agentReady: null, dependsOn: [QUEUE] });
    const after = node('alpha:F-001-T04', { state: 'locked', agentReady: null, dependsOn: [QUEUE] });
    const planned = (current?: Parameters<typeof riverPlan>[1]['current']) =>
      riverPlan([forSession, forQueue, later, after], { queues: 1, ...(current ? { current } : {}) });
    const ids = (plan: ReturnType<typeof riverPlan>) => plan.map((b) => b.steps.map((s) => s.id));
    assert.deepEqual(ids(planned()), [[QUEUE], [after.id]]);
    // One its queue put aside is not carried into the next batch either.
    const put = [
      { step: SESSION, state: 'skipped' as const, note: 'put aside' },
      { step: QUEUE, state: 'open' as const },
    ];
    assert.deepEqual(ids(planned(new Map([[1, put]])) as never).slice(1), [[after.id]]);
  });

  it('a generated queue leaves it out, also behind a prerequisite that the queue holds', () => {
    const later = node('alpha:F-001-T03', { worker: 'session', state: 'locked', agentReady: null, dependsOn: [QUEUE] });
    const after = node('alpha:F-001-T04', { state: 'locked', agentReady: null, dependsOn: [QUEUE] });
    assert.deepEqual(generateQueue([forSession, forQueue, later, after], { queues: [] }).steps, [QUEUE, after.id]);
  });

  it('no milestone stands under the steps for a session, also one that lands after every dated group', () => {
    const now = Date.parse('2027-01-04T09:00:00Z');
    const day = 86_400_000;
    // Starts tomorrow and ends weeks later, so its area lands after the only dated group.
    const long = node(QUEUE, { area: 'pumps', parent: 'F-001' });
    const items = [{ id: QUEUE, start: now + day, workEnd: now + 40 * day }];
    for (const by of ['day', 'week', 'month'] as const) {
      const { groups, milestones } = riverPool([forSession, long], [], items, now, [], by);
      assert.equal(groups.at(-1)!.id, 'session', by);
      assert.ok(milestones.length, by);
      assert.deepEqual([...new Set(milestones.map((m) => m.group))], [groups[0]!.id], by);
    }
  });

  it('the River’s pool puts it under no time, and the words are the same wherever they stand', () => {
    const now = new Date(2030, 0, 8, 9).getTime();
    const items = [SESSION, QUEUE].map((id) => ({ id, start: now, workEnd: now + 3_600_000 }));
    for (const by of ['day', 'week', 'month', 'all'] as const) {
      const { groups } = riverPool([forSession, forQueue], [], items, now, [], by);
      assert.deepEqual(
        groups.at(-1)!.steps.map((s) => s.id),
        [SESSION],
        by,
      );
      assert.deepEqual([groups.at(-1)!.bucket, groups.at(-1)!.at, groups.length], ['session', null, 2], by);
    }
    const step = riverPlan([forQueue], { queues: 1 })[0]!.steps[0]!;
    const says = (l: 'en' | 'it', session: boolean) =>
      stateWords({ ...step, session }, messages[l], { draft: false, now: false });
    assert.deepEqual(says('en', true), ['waits for a session']);
    assert.deepEqual(says('it', true), ['aspetta una sessione']);
    assert.deepEqual(says('en', false), ['to do']);
  });
});

/** Queue 1 with a batch frozen before its step was for a session: a real supervisor and store, invented steps. */
async function supervised(before: WorkGraphNode[], after: WorkGraphNode[]) {
  const db = new DatabaseSync(':memory:');
  const queues = new QueueStore(db);
  const settings = { queues: 1 };
  const starts: string[] = [];
  let nodes = before;
  let card: Record<string, unknown> = {};
  let decision: string | null = null;
  const deps: QueueSupervisorDeps = {
    db,
    settings: () => settings,
    nodes: async () => nodes,
    repos: () => ['alpha'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: () => ({ decision, expires: '2099-01-01T00:00:00.000Z' }),
    act: async (a) => {
      card = a.args;
      return { approvalId: 'ap-1', outcome: 'approval', reason: 'invented' };
    },
    startStep: async (p) => {
      starts.push(p.step);
      const claim = queues.grants.claimJob({ ...p, runner: 'claude', model: 'default', round: 1 });
      queues.grants.setJobId(claim, 'job-1');
      return { state: 'running', jobId: 'job-1' };
    },
    cancelCard: async () => undefined,
    notify: () => undefined,
    timeZone: () => 'UTC',
    branchPrs: async () => [],
  };
  const supervisor = new QueueSupervisor(deps);
  const frozen = before.map((n) => n.id);
  queues.freeze(1, frozen);
  await supervisor.tick();
  approveStartBatch({ grants: queues.grants, queues, count: 1 }, card, 'ap-1');
  decision = 'approve';
  nodes = after;
  await supervisor.tick();
  const steps = Object.fromEntries(
    (db.prepare('SELECT step, state FROM queue_steps WHERE batch = 1').all() as { step: string; state: string }[]).map(
      (r) => [r.step, r.state],
    ),
  );
  return { supervisor, starts, steps };
}

describe('F-185-T69 the supervisor and a step for a session', () => {
  it('a queue starts only the step for a queue, and puts the one for a session aside', async () => {
    const w = await supervised([node(SESSION), node(QUEUE)], [node(SESSION, { worker: 'session' }), node(QUEUE)]);
    assert.deepEqual(w.starts, [QUEUE]);
    assert.deepEqual(w.steps, { [SESSION]: 'skipped', [QUEUE]: 'open' });
  });

  it('a batch with nothing else left is not held by it, and the reason is no stop that a repair ends', async () => {
    const w = await supervised([node(SESSION)], [node(SESSION, { worker: 'session' })]);
    assert.deepEqual(w.starts, []);
    assert.deepEqual(w.steps, { [SESSION]: 'skipped' });
    const { causes, wait } = w.supervisor.status()[0]!;
    assert.deepEqual(causes, ['session']);
    assert.equal(wait, `${SESSION}: not for a queue`);
    assert.equal(explained(causes), true);
  });
});
