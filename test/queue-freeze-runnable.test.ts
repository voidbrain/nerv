// B-435-T01: a freeze takes only steps that can run now. Seen 2026-12-16 on NERV-01: queues froze a step whose
// prerequisite in another repository was still planned (the index called it ready), steps another queue had just skipped,
// and steps already done with their PR open; closing such a batch froze the same steps again. Invented steps only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { QueueStore } from '../src/queue-store.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const at = new Date('2030-01-07T09:00:00Z');
const REPORT = 'Landed: none\nFailed: none\nWaiting on the owner: none\nNext batch: next';

function node(id: string, placement: number, extra: Partial<WorkGraphNode> = {}): WorkGraphNode {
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
    placement,
    ownerKind: null,
    remainingHours: 0.5,
    agentHours: 0.5,
    ownerHours: null,
    estimate: 0.5,
    estimateMissing: false,
    actualHours: null,
    status: 'planned',
    state: 'available',
    source: { repo, file: null, commit: null, url: null },
    slack: null,
    earliestStart: null,
    earliestStartAtLeast: false,
    implementedOn: null,
    closedOn: null,
    notBefore: null,
    prs: [],
    category: 'code',
    agentReady: true,
    claim: null,
    onCriticalPath: false,
    dependsOn: [],
    unlocks: [],
    mustFollow: [],
    mustPrecede: [],
    ...extra,
  };
}

const settle = (q: QueueStore, queue: number) => {
  q.sweep(queue, 'skipped', 'nothing landed', at);
  q.report(queue, REPORT, at);
};
const frozen = (q: QueueStore, queue: number, nodes: WorkGraphNode[]) =>
  q
    .next(queue, nodes, at)
    .batch?.steps.filter((s) => s.state === 'open')
    .map((s) => s.step) ?? [];

describe('B-435-T01 a freeze takes only steps that can run now', () => {
  it('leaves out a step whose prerequisite is still planned, even when the index calls it ready', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const nodes = [
      node('a:F-001-T01', 1, { dependsOn: ['lib:F-009-T05'] }),
      node('lib:F-009-T05', 50, { ownerKind: 'check', agentReady: false }),
      node('a:F-001-T02', 2, { dependsOn: ['lib:F-009-T04'] }),
      node('lib:F-009-T04', 51, { status: 'implemented', agentReady: false }),
      node('a:F-001-T03', 3, { dependsOn: ['a:F-000-T01'] }),
    ];
    // T01 waits on a planned step; T02's prerequisite is merged; T03's is closed (no longer in the graph).
    assert.deepEqual(frozen(q, 1, nodes), ['a:F-001-T02', 'a:F-001-T03']);
  });

  it("leaves out the steps another queue's batch skipped or did, and a step done with its PR still open", () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const nodes = ['a:F-001-T01', 'a:F-001-T02', 'a:F-001-T03', 'a:F-001-T04'].map((id, i) => node(id, i + 1));
    q.freeze(2, ['a:F-001-T01', 'a:F-001-T02'], at);
    q.progress(2, 'a:F-001-T01', { state: 'done', pr: 7 }, at);
    q.progress(2, 'a:F-001-T02', { state: 'skipped', note: 'needs a library part' }, at);
    settle(q, 2);
    q.freeze(2, ['a:F-001-T04'], at);
    assert.deepEqual(frozen(q, 1, nodes), ['a:F-001-T03'], "Q-02's skipped and done steps and its open step");
    // The PR of a done step closed without merging: the step is work again.
    const reopened = nodes.map((n) =>
      n.id === 'a:F-001-T01' ? { ...n, prs: [{ number: 7, state: 'closed', ci: null }] } : n,
    ) as WorkGraphNode[];
    const r = new QueueStore(new DatabaseSync(':memory:'));
    r.freeze(2, ['a:F-001-T01'], at);
    r.progress(2, 'a:F-001-T01', { state: 'done', pr: 7 }, at);
    settle(r, 2);
    assert.deepEqual(frozen(r, 1, reopened.slice(0, 1)), ['a:F-001-T01']);
  });

  // B-445-T05 changed the first half deliberately (2026-12-19): a queue job marks its step done before NERV opens its PR,
  // so a step done with no PR known is held too (review of #1872 had freed it); only the week frees it.
  it('a step marked done, with or without a PR, is work again after a week (review of #1872, B-445-T05)', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    q.freeze(2, ['a:F-001-T01', 'a:F-001-T02'], at);
    q.progress(2, 'a:F-001-T01', { state: 'done' }, at);
    q.progress(2, 'a:F-001-T02', { state: 'done', pr: 8 }, at);
    settle(q, 2);
    const nodes = [node('a:F-001-T01', 1), node('a:F-001-T02', 2)];
    assert.deepEqual(frozen(q, 1, nodes), []);
    const later = new Date(at.getTime() + 8 * 86_400_000);
    const r = new QueueStore(new DatabaseSync(':memory:'));
    r.freeze(2, ['a:F-001-T02'], at);
    r.progress(2, 'a:F-001-T02', { state: 'done', pr: 8 }, at);
    settle(r, 2);
    assert.deepEqual(
      r.next(1, nodes, later).batch?.steps.map((s) => s.step),
      ['a:F-001-T01', 'a:F-001-T02'],
    );
  });

  it('a stopped queue holds none of its skipped steps (owner 2026-12-17: "if queue is holding nothing can i remove it?")', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const nodes = [node('a:F-001-T01', 1), node('a:F-001-T02', 2)];
    q.freeze(2, ['a:F-001-T01', 'a:F-001-T02'], at);
    q.progress(2, 'a:F-001-T02', { state: 'skipped', note: 'later' }, at);
    q.setControl(2, 'stopped', at);
    // Its skipped step is free; its open step stays its own until its batch closes (freeze refuses a step open elsewhere).
    assert.deepEqual(frozen(q, 1, nodes), ['a:F-001-T02']);
  });

  it('freezes nothing and says so when no step can run', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const nodes = [
      node('a:F-001-T01', 1, { dependsOn: ['a:F-001-T02'] }),
      node('a:F-001-T02', 2, { ownerKind: 'check', agentReady: false }),
    ];
    const r = q.next(1, nodes, at);
    assert.equal(r.frozen, false);
    assert.match(r.note, /no step can start now/);
  });
});
