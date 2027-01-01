// B-441-T04: a queue whose every open step waits on another repository's work, a failing check or an owner decision
// is paused by NERV with that reason, and resumes by itself when the cause clears; the owner's Pause or Stop stays.
// F-185-T50 (requirement changed, owner 2026-12-30): the supervisor no longer pauses such a queue; it puts the steps
// aside and the next batch starts (the last describe). Invented data.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { riverPlan, servedLanes } from '../src/batch-river.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { nervHold } from '../src/queue-hold.ts';
import { queueHealth, type QueueIdleStatus } from '../src/queue-idle.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { approveStartBatch, type StartBatchCard } from '../src/queue-start.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';

const node = (id: string, over: Partial<WorkGraphNode> = {}): WorkGraphNode =>
  ({
    id,
    repo: id.slice(0, id.indexOf(':')),
    state: 'available',
    status: 'planned',
    dependsOn: [],
    prs: [],
    block: null,
    ownerKind: null,
    category: 'code',
    lane: 'agent',
    agentHours: 1,
    ownerHours: 0,
    stepId: id.slice(id.indexOf(':') + 1),
    kind: 'step',
    title: `Invented ${id}`,
    remainingHours: 1,
    runner: null,
    placement: null,
    ...over,
  }) as WorkGraphNode;

describe('B-441-T04 nervHold', () => {
  it('holds when every open step waits on another repository, a failing check or an owner decision', () => {
    const nodes = [
      node('nerv:F-1-T01', { dependsOn: ['bricks:F-9-T01'] }),
      node('bricks:F-9-T01'),
      node('nerv:F-1-T02', { dependsOn: ['nerv:F-1-T00'] }),
      node('nerv:F-1-T00', { prs: [{ number: 42, state: 'open', ci: 'failure' }] }),
      node('nerv:F-1-T03', { dependsOn: ['nerv:F-1-T09'] }),
      node('nerv:F-1-T09', { category: 'owner-check' }),
    ];
    const hold = nervHold(['nerv:F-1-T01', 'nerv:F-1-T02', 'nerv:F-1-T03'], nodes);
    assert.deepEqual(hold?.on, ['bricks:F-9-T01', 'nerv:F-1-T00 #42', 'nerv:F-1-T09']);
    // B-441-T08, review of #2000: a failing check and an owner step are their own causes, not 'prerequisite'.
    assert.deepEqual(hold?.causes, ['prerequisite', 'pr-check', 'owner']);
  });

  it('the owner block a prerequisite reaches is named', () => {
    const nodes = [
      node('nerv:F-1-T01', { dependsOn: ['nerv:F-1-T00'] }),
      node('nerv:F-1-T00', { block: { kind: 'owner', id: 'nerv:F-1-T08' } }),
    ];
    assert.deepEqual(nervHold(['nerv:F-1-T01'], nodes), { on: ['nerv:F-1-T08'], causes: ['owner'] });
  });

  it('does not hold when one step can run, waits on agent work in its own repository, or there is no step', () => {
    const bricks = node('bricks:F-9-T01');
    const out = node('nerv:F-1-T01', { dependsOn: ['bricks:F-9-T01'] });
    assert.equal(nervHold(['nerv:F-1-T01', 'nerv:F-1-T02'], [out, bricks, node('nerv:F-1-T02')]), null);
    const own = node('nerv:F-1-T03', { dependsOn: ['nerv:F-1-T00'] });
    assert.equal(nervHold(['nerv:F-1-T03'], [own, node('nerv:F-1-T00')]), null);
    assert.equal(nervHold([], [bricks]), null);
    // A prerequisite in another queue's batch is NERV's own work.
    assert.equal(nervHold(['nerv:F-1-T01'], [out, bricks], new Set(['bricks:F-9-T01'])), null);
  });

  // B-441-T08: merged is not verified; the step waiting on an implemented prerequisite names it and its PR.
  it('names a prerequisite that is merged but not verified, in its own or another repository', () => {
    const merged = { prs: [{ number: 7, state: 'merged', ci: null }], status: 'implemented' };
    const nodes = [
      node('nerv:F-1-T01', { dependsOn: ['nerv:F-1-T00'] }),
      node('nerv:F-1-T00', merged),
      node('nerv:F-1-T02', { dependsOn: ['bricks:F-9-T01'] }),
      node('bricks:F-9-T01', { ...merged, prs: [{ number: 12, state: 'merged', ci: null }] }),
    ];
    const hold = nervHold(['nerv:F-1-T01', 'nerv:F-1-T02'], nodes);
    assert.deepEqual(hold?.on, [
      'nerv:F-1-T00 to be verified (merged in #7)',
      'bricks:F-9-T01 to be verified (merged in #12)',
    ]);
    assert.deepEqual(hold?.causes, ['verification']);
    // Review of #2000: the action names the verification, not "done or merged".
    const status: QueueIdleStatus = {
      queue: 1,
      control: null,
      batch: 32,
      job: null,
      wait: `waits on ${hold!.on.join(', ')}`,
      causes: hold!.causes,
    };
    const [h] = queueHealth([status], new Map(), new Date('2030-01-01T01:00:00Z'), 'en');
    assert.equal(h!.state, 'waiting');
    assert.deepEqual(h!.causes, ['verification']);
    assert.equal(h!.action, 'starts once the prerequisite is verified');
    assert.doesNotMatch(h!.action!, /merged/);
    const [it] = queueHealth([status], new Map(), new Date('2030-01-01T01:00:00Z'), 'it');
    assert.equal(it!.action, 'avvia quando il prerequisito è verificato');
  });

  it('resumes by itself once the cause clears', () => {
    const out = node('nerv:F-1-T01', { dependsOn: ['bricks:F-9-T01'] });
    assert.ok(nervHold(['nerv:F-1-T01'], [out, node('bricks:F-9-T01')]));
    assert.equal(nervHold(['nerv:F-1-T01'], [out, node('bricks:F-9-T01', { state: 'done' })]), null);
  });
});

// F-185-T50 (owner 2026-12-30: "it should never have stopped the whole queue"; it replaces the hold of B-441-T04 and
// review of #1907). Across the join: queue store → supervisor pass → steps put aside → next freeze.
describe('F-185-T50 a batch whose every step waits is put aside, and the queue goes on', () => {
  const REPORT = 'Landed: none\nFailed: none\nWaiting on the owner: none\nNext batch: next';
  const A1 = 'alpha:F-001-T01';
  const B9 = 'beta:F-009-T01';
  const A2 = 'alpha:F-002-T01';

  it('puts the steps aside with their reason, is not paused, and the next batch takes them back once the wait is over', async () => {
    const db = new DatabaseSync(':memory:');
    const queues = new QueueStore(db);
    const clock = new Date('2030-01-08T10:30:00Z');
    let graph = [
      node(A1, { dependsOn: [B9], agentReady: true } as Partial<WorkGraphNode>),
      node(B9, { category: 'owner-check' }),
    ];
    const cards: { id: string; args: StartBatchCard }[] = [];
    const notes: string[] = [];
    const starts: string[] = [];
    const supervisor = new QueueSupervisor({
      db,
      settings: () => ({ queues: 1 }),
      nodes: async () => graph,
      repos: () => ['alpha'],
      queueRunner: () => DEFAULT_QUEUE_RUNNER,
      localModel: () => undefined,
      language: () => 'en',
      note: () => undefined,
      approval: () => null,
      act: async (action) => {
        cards.push({ id: `ap-${cards.length + 1}`, args: action.args as unknown as StartBatchCard });
        return { approvalId: `ap-${cards.length}`, outcome: 'approval', reason: 'invented' };
      },
      startStep: async (p) => {
        starts.push(p.step);
        return { state: 'running', jobId: 'job-1' };
      },
      notify: (message) => notes.push(message),
      now: () => clock,
    });
    queues.freeze(1, [A1], clock);
    await supervisor.tick();
    approveStartBatch(
      { grants: queues.grants, queues, count: 1 },
      cards[0]!.args as unknown as Record<string, unknown>,
      'ap-1',
    );
    await supervisor.tick();
    const status = supervisor.status()[0]!;
    assert.notEqual(status.state, 'paused');
    assert.deepEqual(
      queues.current(1)!.steps.map((s) => [s.step, s.state, s.note]),
      [[A1, 'skipped', `put aside: waits on ${B9}`]],
    );
    assert.equal(queues.grants.get(1, 1)!.state, 'ended');
    assert.deepEqual(starts, []);
    // Nothing changed: the next freeze leaves the step aside and says so.
    queues.sweep(1, 'skipped', 'invented');
    queues.report(1, REPORT);
    assert.equal(queues.next(1, graph, clock).frozen, false);
    // The wait is over: the step comes back by itself in the next batch.
    graph = [
      node(A1, { dependsOn: [B9], agentReady: true } as Partial<WorkGraphNode>),
      node(B9, { status: 'done', state: 'done' }),
    ];
    const again = queues.next(1, graph, clock);
    assert.ok(again.frozen && again.batch!.steps.some((s) => s.step === A1), again.note);
  });

  for (const language of ['en', 'it'] as const)
    it(`a step put aside for two waits running comes back once the second is over (${language})`, async () => {
      const db = new DatabaseSync(':memory:');
      const queues = new QueueStore(db);
      const clock = new Date('2030-01-08T10:30:00Z');
      const B8 = 'beta:F-008-T01';
      const graphOf = (open: string[], done: string[]) => [
        node(A1, { dependsOn: [...done, ...open], agentReady: true } as Partial<WorkGraphNode>),
        ...open.map((id) => node(id)),
        ...done.map((id) => node(id, { status: 'done', state: 'done' })),
      ];
      let graph = graphOf([B9], []);
      const cards: { id: string; args: StartBatchCard }[] = [];
      const supervisor = new QueueSupervisor({
        db,
        settings: () => ({ queues: 1 }),
        nodes: async () => graph,
        repos: () => ['alpha'],
        queueRunner: () => DEFAULT_QUEUE_RUNNER,
        localModel: () => undefined,
        language: () => language,
        note: () => undefined,
        approval: () => null,
        act: async (a) => {
          cards.push({ id: `ap-${cards.length + 1}`, args: a.args as unknown as StartBatchCard });
          return { approvalId: `ap-${cards.length}`, outcome: 'approval', reason: 'r' };
        },
        startStep: async () => ({ state: 'running', jobId: 'job-1' }),
        notify: () => undefined,
        now: () => clock,
      });
      queues.freeze(1, [A1], clock);
      const putAside = async (batch: number) => {
        await supervisor.tick();
        const { args, id } = cards.at(-1)!;
        assert.equal(args.batch, batch);
        approveStartBatch({ grants: queues.grants, queues, count: 1 }, { ...args }, id);
        await supervisor.tick();
        assert.equal(queues.current(1)!.steps[0]!.state, 'skipped');
        queues.sweep(1, 'skipped', 'invented');
        queues.report(1, REPORT);
      };
      await putAside(1);
      graph = graphOf([], [B9]);
      assert.ok(queues.next(1, graph, clock).frozen);
      graph = graphOf([B8], [B9]);
      await putAside(2);
      assert.deepEqual(queues.skippedTwice(), [], 'it does not wait on the owner either');
      graph = graphOf([], [B9, B8]);
      const third = queues.next(1, graph, clock);
      assert.ok(third.frozen && third.batch!.steps.some((s) => s.step === A1), third.note);
    });

  it('the river plans it so too: back in its own queue, and in no other queue before', () => {
    const nodes = Array.from({ length: 30 }, (_, i) =>
      node(`alpha:F-1${String(i).padStart(2, '0')}-T01`, { agentReady: true, placement: i } as Partial<WorkGraphNode>),
    );
    const aside = nodes[0]!.id;
    const batch = {
      queue: 2,
      batch: 2,
      frozen: '2030-01-08T10:00:00Z',
      closing: { sweep: 'skipped', updated: '2030-01-08T11:00:00Z' },
      carried: [{ step: aside, from: 1, reason: `put aside: waits on ${B9}` }],
      steps: [{ step: aside, state: 'skipped', note: 'put aside: waits on beta:F-008-T01', pr: null }],
    };
    const { closed, numbers } = servedLanes([batch], []);
    const plan = riverPlan(nodes, { queues: 2, rounds: 1, current: new Map(), closed, numbers });
    const holds = (queue: number) => plan.some((b) => b.queue === queue && b.steps.some((s) => s.id === aside));
    assert.deepEqual([holds(1), holds(2)], [false, true]);
  });

  // F-185-T65: a step put aside is known by its mark, not by the first words of its note (the owner's language).
  describe('F-185-T65 the mark of a step put aside', () => {
    const open = (note: string, aside: boolean, queues: QueueStore, clock: Date) => {
      queues.progress(1, A1, { state: 'skipped', note, ...(aside ? { aside: true } : {}) } as never, clock);
      queues.sweep(1, 'skipped', 'invented');
      queues.report(1, REPORT);
    };

    it('a wait put aside never counts as skipped, whatever its note says, and the verification wait too', () => {
      const queues = new QueueStore(new DatabaseSync(':memory:'));
      const clock = new Date('2030-01-08T10:30:00Z');
      const graph = [node(A1, { agentReady: true } as Partial<WorkGraphNode>)];
      queues.freeze(1, [A1], clock);
      open('in attesa di un controllo', true, queues, clock);
      assert.ok(queues.next(1, graph, clock).frozen);
      open(`waits on ${B9}, awaiting verification`, true, queues, clock);
      assert.deepEqual(queues.skippedTwice(), []);
      assert.ok(queues.next(1, graph, clock).frozen, 'it comes back by itself');
    });

    it('a note that only begins with the old words is a real skip without the mark', () => {
      const queues = new QueueStore(new DatabaseSync(':memory:'));
      const clock = new Date('2030-01-08T10:30:00Z');
      const graph = [node(A1, { agentReady: true } as Partial<WorkGraphNode>)];
      queues.freeze(1, [A1], clock);
      open('put aside: by hand', false, queues, clock);
      assert.ok(queues.next(1, graph, clock).frozen);
      open('put aside: by hand', false, queues, clock);
      assert.equal(queues.skippedTwice().length, 1);
    });
  });

  it('a batch with one step that can still run is not put aside', async () => {
    assert.equal(nervHold([A1, A2], [node(A1, { dependsOn: [B9] }), node(B9), node(A2)]), null);
  });
});
