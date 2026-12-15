// F-185-T04 (docs/design/F-185-T04.md, item 10): restart. At nervous start a running EVA receipt whose runner died
// becomes uncertain (a queue job's and the owner's own), the queue job and its grant are interrupted, and no card is
// proposed until the owner reconciles; then exactly one new card, under which the interrupted step is tried again.
// Fakes for the card and the step start; the nervous start itself through a real Runtime. Invented steps only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { EvaJobs } from '../src/eva-jobs.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { approveStartBatch, QUEUE_PROMPT, type StartBatchCard } from '../src/queue-start.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const A1 = 'alpha:F-001-T01';
const A2 = 'alpha:F-001-T02';
const DEAD_PID = 999_999;
const node = (id: string) =>
  ({
    id,
    repo: 'alpha',
    stepId: id.split(':')[1],
    kind: 'step',
    state: 'available',
    status: 'planned',
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    runner: null,
  }) as unknown as WorkGraphNode;

/** A store as a crash left it: queue 1's batch approved, its job running on a runner that is gone, plus an owner job. */
function crashed(path: string) {
  const store = new Store(path);
  store.forecastSettings().save({ queues: 1 });
  const q = store.queues();
  const b = q.freeze(1, [A1, A2]);
  const steps = [A1, A2].map((step) => ({ step, repo: 'alpha', runner: 'claude' as const, model: 'default' }));
  const g = q.grants.propose(1, b.batch, b.frozen, steps)!;
  q.grants.setApproval(1, b.batch, g.round, 'ap-old');
  assert.ok(q.grants.approve(1, b.batch, 'ap-old'));
  const claim = q.grants.claimJob({ queue: 1, batch: b.batch, step: A1, runner: 'claude', model: 'default', round: 1 });
  q.grants.setJobId(claim, 'f-001-t01-aaaa1111');
  const eva = new EvaJobs(store.db);
  eva.begin({
    id: 'coding-f-001-t01-aaaa1111',
    sortieId: store.ledger.openSortie('owner', 'Queue A, batch 1', 'trusted'),
    key: 'coding:alpha',
    hash: 'claude:',
  });
  eva.begin({
    id: 'coding-owner-bbbb2222',
    sortieId: store.ledger.openSortie('owner', 'An owner job', 'trusted'),
    key: 'coding:beta',
    hash: 'codex:',
  });
  store.db.prepare("UPDATE eva_jobs SET runner = ?, runner_started = 'invented'").run(DEAD_PID);
  return { store, q, b };
}

describe('F-185-T04 restart: recovery at nervous start, a new card only after reconcile', () => {
  it('recovers, waits for reconcile, then proposes exactly one card and tries the interrupted step again', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-queue-restart-'));
    roots.push(root);
    const { store, q, b } = crashed(join(root, 'nerv.db'));
    store.recoverQueues();
    const eva = new EvaJobs(store.db);
    assert.equal(eva.receipt('coding-f-001-t01-aaaa1111')!.state, 'uncertain');
    assert.equal(eva.receipt('coding-owner-bbbb2222')!.state, 'uncertain', 'the owner’s own job too');
    assert.equal(q.grants.jobs(1, b.batch)[0]!.state, 'interrupted');
    assert.equal(q.grants.get(1, b.batch)!.state, 'interrupted');

    const cards: { id: string; args: StartBatchCard }[] = [];
    const starts: string[] = [];
    const supervisor = new QueueSupervisor({
      db: store.db,
      settings: () => store.forecastSettings().get(),
      nodes: async () => [node(A1), node(A2)],
      repos: () => ['alpha'],
      queueRunner: () => DEFAULT_QUEUE_RUNNER,
      localModel: () => undefined,
      language: () => 'en',
      note: () => undefined,
      approval: () => ({ decision: null, expires: '2999-01-01T00:00:00.000Z' }),
      act: async (action) => {
        cards.push({ id: `ap-${cards.length + 1}`, args: action.args as unknown as StartBatchCard });
        return { approvalId: `ap-${cards.length}`, outcome: 'approval', reason: 'Pattern Blue' };
      },
      startStep: async (p) => {
        starts.push(p.step);
        return { state: 'failed', reason: 'invented: not started in this test' };
      },
    });
    await supervisor.tick();
    await supervisor.tick();
    assert.equal(cards.length, 0, 'no card while a receipt of the queue is uncertain');
    assert.match(supervisor.status()[0]!.wait!, /waits for you to reconcile \(nerv eva reconcile\)/);

    eva.reconcile(store.ledger, 'coding-f-001-t01-aaaa1111', 'invented: the job made one commit, nothing pushed');
    await supervisor.tick();
    await supervisor.tick();
    assert.equal(cards.length, 1);
    assert.equal(cards[0]!.args.template, QUEUE_PROMPT);
    assert.equal(q.grants.get(1, b.batch)!.round, 2);
    approveStartBatch({ grants: q.grants, queues: q, count: 1 }, cards[0]!.args as never, 'ap-1');
    await supervisor.tick();
    assert.deepEqual(starts, [A1], 'the interrupted step is tried again under the new card');
    store.close();
  });

  it('the nervous process runs the recovery when it starts', { timeout: 60_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-queue-restart-nervous-'));
    roots.push(root);
    const path = join(root, 'nerv.db');
    const { store, b } = crashed(path);
    store.close();
    const runtime = new Runtime(path);
    try {
      await runtime.ready();
    } finally {
      await runtime.close();
    }
    const after = new Store(path);
    assert.equal(new EvaJobs(after.db).receipt('coding-f-001-t01-aaaa1111')!.state, 'uncertain');
    assert.equal(after.queues().grants.jobs(1, b.batch)[0]!.state, 'interrupted');
    assert.equal(after.queues().grants.get(1, b.batch)!.state, 'interrupted');
    after.close();
  });
});
