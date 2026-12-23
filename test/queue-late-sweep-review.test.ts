// B-482, review of #2169: the late sweep must not block the service (its evidence is read asynchronously); a step
// missing from the work graph is never settled as close; the owner hears one digest every few hours, not one per pass;
// a step only the owner can check is settled for the owner only once its PR merged. Invented data.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore, type QueueBatch } from '../src/queue-store.ts';
import { LATE_DIGEST_EVERY_MS, LATE_SWEEP_EVERY_MS, QueueSupervisor } from '../src/queue-supervisor.ts';
import { readSweepEvidence, type StepEvidence } from '../src/queue-sweep.ts';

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
    sweepEvidence: async (batch: QueueBatch) => {
      read.push(batch.steps.map((s) => s.step));
      // A slow gh: the evidence comes later, as a real read through gh does.
      await new Promise((r) => setTimeout(r, 30));
      return evidence;
    },
    notify: (m) => said.push(m),
    now: () => now,
  });
  return {
    q,
    supervisor,
    evidence,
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

const deviceOpen: StepEvidence = { ...device, pr: { state: 'OPEN', mergeCommit: null }, runs: null };

describe('B-482 review of #2169', () => {
  it('reads the evidence through a slow gh without blocking: timers run while it waits', async () => {
    const calls: string[] = [];
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    const slowGh = async (args: string[]): Promise<string> => {
      calls.push(args[0]!);
      await new Promise((r) => setTimeout(r, 25));
      if (args[0] === 'api') return JSON.stringify({ acceptance: ['It works.'] });
      if (args[0] === 'pr') return JSON.stringify({ state: 'MERGED', mergeCommit: { oid: 'abcdef1234567' } });
      return JSON.stringify(ci);
    };
    const batch: QueueBatch = {
      queue: 1,
      batch: 1,
      frozen: '2030-01-08T09:00:00Z',
      steps: [{ step: A, state: 'done', pr: 7, note: null, updated: null }],
    };
    try {
      const evidence = await readSweepEvidence(batch, slowGh);
      assert.deepEqual(calls, ['api', 'pr', 'run']);
      assert.deepEqual(evidence.get(A)!.pr, { state: 'MERGED', mergeCommit: 'abcdef1234567' });
      assert.ok(ticks >= 3, `timers ran while gh was read (${ticks})`);
    } finally {
      clearInterval(timer);
    }
  });

  it('a step missing from the work graph stays wait, never close', async () => {
    const w = world();
    await closedWhileOpen(w);
    w.evidence.set(A, merged);
    w.setNodes([]);
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    const late = w.q.lateSweeps();
    assert.equal(late.length, 1);
    assert.equal(late[0]!.verdict, 'wait');
    assert.match(late[0]!.reason, /not in the work graph/);
    assert.equal(w.said.filter((m) => m.includes(A)).length, 0);
  });

  it('a step closed in the work graph is settled without a word', async () => {
    const w = world();
    await closedWhileOpen(w);
    w.setNodes([node(A, 'closed', 'done')]);
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    assert.equal(w.q.lateSweeps()[0]!.reason, 'closed in the work graph');
    assert.equal(w.said.length, 0);
  });

  it('the owner hears one digest every few hours, however many passes settle steps', async () => {
    const w = world();
    await closedWhileOpen(w, [A, B]);
    w.evidence.set(A, merged);
    w.setNodes([node(A, 'implemented'), node(B, 'in-progress')]);
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    assert.equal(w.said.length, 1);
    assert.match(w.said[0]!, /alpha:F-001-T01/);
    w.evidence.set(B, merged);
    w.setNodes([node(A, 'implemented'), node(B, 'implemented')]);
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    assert.equal(w.q.lateSweeps().find((l) => l.step === B)!.verdict, 'close');
    assert.equal(w.said.length, 1, 'held for the next digest');
    w.later(LATE_DIGEST_EVERY_MS);
    await w.supervisor.tick();
    assert.equal(w.said.length, 2);
    assert.match(w.said[1]!, /alpha:F-001-T02/);
    assert.doesNotMatch(w.said[1]!, /alpha:F-001-T01/);
  });

  it('a step only the owner can check waits while its PR is open, and goes to the owner once it merged', async () => {
    const w = world();
    await closedWhileOpen(w);
    w.evidence.set(A, deviceOpen);
    w.setNodes([node(A, 'in-progress')]);
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    assert.equal(w.q.lateSweeps()[0]!.verdict, 'wait');
    assert.equal(w.said.length, 0);
    w.evidence.set(A, device);
    w.setNodes([node(A, 'implemented')]);
    w.later(LATE_SWEEP_EVERY_MS);
    await w.supervisor.tick();
    assert.equal(w.q.lateSweeps()[0]!.verdict, 'owner');
    assert.equal(w.said.length, 1);
  });
});
