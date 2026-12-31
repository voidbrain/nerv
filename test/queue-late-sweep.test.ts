// B-482: the batch closing sweep ran once, when the batch's jobs ended, and closed only steps whose PR had already
// merged. PRs land hours later in trains, and nothing swept again: 152 closings in two days said "sweep: nothing to
// close". Across the join: queue store → supervisor → sweep proposal → store and the owner's inbox. Invented data.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore, type QueueBatch } from '../src/queue-store.ts';
import { LATE_SWEEP_EVERY_MS, QueueSupervisor } from '../src/queue-supervisor.ts';
import { readSweepEvidence, sweepProposal, type StepEvidence } from '../src/queue-sweep.ts';

const A = 'alpha:F-001-T01';
const B = 'alpha:F-001-T02';

const ci = [
  {
    databaseId: 9,
    workflowName: 'CI',
    status: 'completed',
    conclusion: 'success',
    attempt: 1,
    event: 'push',
    headBranch: 'main',
  },
];
const open: StepEvidence = {
  task: { acceptance: ['It works.'] },
  pr: { state: 'OPEN', mergeCommit: null },
  runs: null,
};
const merged: StepEvidence = {
  task: { acceptance: ['It works.'] },
  pr: { state: 'MERGED', mergeCommit: 'abcdef1234567' },
  runs: ci,
};
const device: StepEvidence = {
  task: { category: 'hardware', acceptance: ['The printer prints it.'] },
  pr: { state: 'MERGED', mergeCommit: 'abcdef7654321' },
  runs: ci,
};

function node(id: string, status: string, state: WorkGraphNode['state'] = 'available'): WorkGraphNode {
  const [repo, stepId] = id.split(':') as [string, string];
  return {
    id,
    repo,
    stepId,
    parent: `${repo}:${stepId.slice(0, 5)}`,
    kind: 'step',
    title: id,
    lane: 'agent',
    runner: null,
    areas: [],
    area: 'misc',
    areaRank: null,
    pinned: false,
    block: null,
    placement: 1,
    ownerKind: null,
    remainingHours: 0,
    agentHours: 1,
    ownerHours: null,
    estimate: 1,
    estimateMissing: false,
    actualHours: null,
    status,
    state,
    source: { repo, file: null, commit: null, url: null },
    slack: null,
    earliestStart: null,
    earliestStartAtLeast: false,
    implementedOn: null,
    closedOn: null,
    notBefore: null,
    prs: [],
    category: 'code',
    agentReady: false,
    claim: null,
    onCriticalPath: false,
    dependsOn: [],
    unlocks: [],
    mustFollow: [],
    mustPrecede: [],
  };
}

function world() {
  const db = new DatabaseSync(':memory:');
  const q = new QueueStore(db);
  const evidence = new Map<string, StepEvidence>();
  /** What is read of a pull request, where a step has several. */
  const ofPr = new Map<number, StepEvidence>();
  let nodes: WorkGraphNode[] = [];
  let now = new Date('2030-01-08T10:00:00Z');
  const read: string[][] = [];
  const said: string[] = [];
  const supervisor = new QueueSupervisor({
    db,
    settings: () => ({ queues: 1 }),
    nodes: async () => nodes,
    repos: () => ['alpha'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: () => null,
    act: async () => ({ approvalId: 'ap-1', outcome: 'approval', reason: 'invented' }),
    startStep: async () => ({ state: 'failed', reason: 'not in this test' }),
    timeZone: () => 'UTC',
    sweepEvidence: (batch: QueueBatch) => {
      read.push(batch.steps.map((s) => s.step));
      return new Map(batch.steps.map((s) => [s.step, (ofPr.get(s.pr ?? 0) ?? evidence.get(s.step))!]));
    },
    notify: (m) => said.push(m),
    now: () => now,
  });
  return {
    q,
    supervisor,
    evidence,
    ofPr,
    read,
    said,
    setNodes: (n: WorkGraphNode[]) => (nodes = n),
    later: (ms: number) => (now = new Date(now.getTime() + ms)),
    now: () => now,
  };
}

/** Q-01 batch 1 with A (and B) done on PRs 7 (and 8) still open, closed by the supervisor's own sweep. */
async function closedWhileOpen(w: ReturnType<typeof world>, steps = [A]) {
  w.q.freeze(1, steps, new Date('2030-01-08T09:00:00Z'));
  steps.forEach((s, i) => {
    w.evidence.set(s, open);
    w.q.progress(1, s, { state: 'done', pr: 7 + i }, w.now());
  });
  w.setNodes(steps.map((s) => node(s, 'in-progress')));
  await w.supervisor.tick();
  assert.equal(w.q.closing(1, 1)!.note, 'sweep: nothing to close', 'closed before the PRs merged');
}

describe('B-482 the closing sweep runs again once a PR merges after its batch closed', () => {
  it('a step whose PR merged later is proposed for closing, with its evidence, and the owner is told once', async () => {
    const w = world();
    await closedWhileOpen(w);
    w.evidence.set(A, merged);
    w.setNodes([node(A, 'implemented')]);
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    const late = w.q.lateSweeps();
    assert.equal(late.length, 1);
    assert.equal(late[0]!.step, A);
    assert.equal(late[0]!.verdict, 'close');
    assert.match(late[0]!.reason, /PR #7 merged as abcdef123; CI on main passed on the first attempt/);
    assert.equal(w.said.filter((m) => m.includes(A)).length, 1);
    assert.match(
      w.said.find((m) => m.includes(A))!,
      /alpha: alpha:F-001-T01 · #7/,
    );
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    assert.equal(w.said.filter((m) => m.includes(A)).length, 1, 'said once');
    assert.equal(w.read.filter((r) => r.includes(A)).length, 2, 'a settled step is not read again');
  });

  it('a step only the owner can check (a device, a look, the phone) goes to the owner, never to closing', async () => {
    const w = world();
    await closedWhileOpen(w);
    w.evidence.set(A, device);
    w.setNodes([node(A, 'implemented')]);
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    assert.equal(w.q.lateSweeps()[0]!.verdict, 'owner');
    const line = w.said.find((m) => m.includes(A));
    assert.match(line ?? '', /only you can check/);
    assert.match(line ?? '', /category hardware/);
  });

  it('a PR still open is asked again after the wait, not on every pass; a closed step is not read', async () => {
    const w = world();
    await closedWhileOpen(w, [A, B]);
    w.setNodes([node(A, 'in-progress'), node(B, 'closed', 'done')]);
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    assert.deepEqual(w.read.at(-1), [A], 'B is closed in the graph: not read');
    assert.equal(w.q.lateSweeps()[0]!.verdict, 'wait');
    const reads = w.read.length;
    w.later(60_000);
    await w.supervisor.tick();
    assert.equal(w.read.length, reads, 'not again within the wait');
    w.evidence.set(A, merged);
    w.setNodes([node(A, 'implemented'), node(B, 'closed', 'done')]);
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    assert.equal(w.q.lateSweeps().find((l) => l.step === A)!.verdict, 'close');
  });
});

describe('F-185-T67 a step whose pull request merged with a part of it left', () => {
  const part: StepEvidence = { ...merged, task: { acceptance: ['It works.'], status: 'planned', hoursLeft: 0.5 } };
  const half = () => ({ ...node(A, 'planned'), remainingHours: 0.5, agentReady: true });

  it('is not told as one that can close, and the rest of it can be taken before the week is over', async () => {
    const w = world();
    await closedWhileOpen(w);
    const taken = () => w.q.heldSteps([half()], w.now()).taken.has(A);
    assert.ok(taken(), 'its pull request is open');
    w.evidence.set(A, part);
    w.setNodes([half()]);
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    const [late] = w.q.lateSweeps();
    assert.equal(late!.verdict, 'wait');
    assert.match(late!.reason, /0\.5 h/);
    assert.deepEqual(w.said, []);
    assert.ok(!taken());
    w.q.freeze(2, [A], w.now());
    w.q.progress(2, A, { state: 'done', pr: 9 }, w.now());
    assert.ok(taken(), 'the pull request of the rest holds it again');
  });

  it('stays the queues’ also when its kind of work is the owner’s to check: nobody is asked to look yet', async () => {
    const w = world();
    await closedWhileOpen(w);
    w.evidence.set(A, { ...part, task: { ...(part.task as object), acceptance: ['A visual check.'] } as never });
    w.setNodes([half()]);
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    assert.equal(w.q.lateSweeps()[0]!.verdict, 'wait');
    assert.deepEqual(w.said, []);
  });

  /** The next pull request of the step, from another queue, and the late sweep after it merged. */
  const next = async (w: ReturnType<typeof world>, queue: number, pr: number, evidence: StepEvidence) => {
    w.later(60_000);
    w.q.freeze(queue, [A], w.now());
    w.q.progress(queue, A, { state: 'done', pr }, w.now());
    w.ofPr.set(pr, open);
    await w.supervisor.tick();
    w.ofPr.set(pr, evidence);
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    assert.equal(w.q.lateSweeps()[0]!.pr, pr, 'judged by its newest pull request');
  };

  it('is judged by its second pull request once there is one: red CI on main is not told as closable', async () => {
    const w = world();
    await closedWhileOpen(w);
    w.setNodes([half()]);
    w.ofPr.set(7, part);
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    // The second one finished the step in its record, which every reading of the step has from then on.
    w.ofPr.set(7, merged);
    await next(w, 2, 9, { ...merged, runs: [{ ...ci[0]!, conclusion: 'failure' }] });
    const [late] = w.q.lateSweeps();
    assert.equal(late!.verdict, 'wait');
    assert.match(late!.reason, /CI on main failed/);
    assert.deepEqual(w.said, []);
  });

  it('is free after its first and its second pull request, and held after the third within seven days', async () => {
    const w = world();
    await closedWhileOpen(w);
    const taken = () => w.q.heldSteps([half()], w.now()).taken.has(A);
    w.setNodes([half()]);
    w.ofPr.set(7, part);
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    assert.ok(!taken(), 'after the first');
    await next(w, 2, 9, part);
    assert.ok(!taken(), 'after the second');
    await next(w, 3, 10, part);
    assert.match(w.q.lateSweeps()[0]!.reason, /0\.5 h/);
    assert.ok(taken(), 'after the third');
  });

  it('that is implemented, or has no hours left, closes as before', async () => {
    for (const task of [
      { acceptance: ['It works.'], status: 'implemented', hoursLeft: 0.5 },
      { acceptance: ['It works.'], status: 'planned', hoursLeft: 0 },
    ]) {
      const w = world();
      await closedWhileOpen(w);
      w.evidence.set(A, { ...merged, task });
      w.later(LATE_SWEEP_EVERY_MS);
      await w.supervisor.tick();
      assert.equal(w.q.lateSweeps()[0]!.verdict, 'close');
    }
  });

  it('is read from its record on main', async () => {
    const batch = {
      queue: 1,
      batch: 1,
      frozen: '',
      steps: [{ step: A, state: 'done', pr: null, note: null, updated: null }],
    };
    const raw = { acceptance: ['It works.'], status: 'planned', effort: { agentHours: 0.5 } };
    const { task } = (await readSweepEvidence(batch as QueueBatch, () => JSON.stringify(raw))).get(A)!;
    assert.ok(typeof task === 'object');
    assert.deepEqual([task.status, task.hoursLeft], ['planned', 0.5]);
  });

  it('is not judged by its old record when the pull request merges between the two readings', async () => {
    const batch = {
      queue: 1,
      batch: 1,
      frozen: '',
      steps: [{ step: A, state: 'done', pr: 7, note: null, updated: null }],
    } as QueueBatch;
    let calls = 0;
    const evidence = await readSweepEvidence(batch, (args) => {
      const isMerged = calls++ > 0;
      if (args[0] === 'run') return '[]';
      if (args[0] === 'pr')
        return JSON.stringify(
          isMerged ? { state: 'MERGED', mergeCommit: { oid: 'abcdef1234567' } } : { state: 'OPEN', mergeCommit: null },
        );
      return JSON.stringify({
        acceptance: ['It works.'],
        status: isMerged ? 'implemented' : 'planned',
        effort: { agentHours: isMerged ? 0 : 0.5 },
      });
    });
    assert.doesNotMatch(sweepProposal(batch, evidence)[0]!.reason, /part of it is left/);
  });
});
