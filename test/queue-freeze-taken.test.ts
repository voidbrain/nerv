// B-445-T05 and B-445-T06: a freeze never takes a step another queue (or the same one) has done or is doing, or that an
// open PR names, and a skip made by a queue job holds in every queue. Seen 2026-12-19 on NERV-01: from 07:45 the queues
// froze one-step batches of steps already done whose PR was open, not merged (a:B-430-T01 about ten times across Q-01
// and Q-02): a queue job marks a step done before NERV opens its PR, so the done row had no PR and held nothing; and a
// step skipped by its job a minute after the freeze was frozen again, its skip unmarked (the supervisor had not seen it
// yet). Invented steps only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { QueueStore } from '../src/queue-store.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const at = new Date('2030-01-07T09:00:00Z');
const REPORT = 'Landed: none\nFailed: none\nWaiting on the owner: none\nNext batch: next';
const T1 = 'a:F-001-T01';
const T2 = 'a:F-001-T02';
const T3 = 'a:F-001-T03';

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
const graph = () => [node(T1, 1), node(T2, 2), node(T3, 3)];
const steps = (r: { frozen: boolean; batch: { steps: { step: string }[] } | null }) =>
  r.frozen ? r.batch!.steps.map((s) => s.step) : [];

describe('B-445-T05 a freeze leaves out a step taken elsewhere', () => {
  it('a step done in another queue with no PR known yet is left out, and the note says where', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    q.freeze(2, [T1], at);
    q.progress(2, T1, { state: 'done', note: 'committed; NERV opens the PR' }, at);
    settle(q, 2);
    const r = q.next(1, graph(), at);
    assert.deepEqual(steps(r), [T2, T3]);
    assert.match(r.note, /a:F-001-T01 taken by Q-02 batch 1 \(done\)/);
  });

  it("a step done in the same queue's batch before, with no PR known, is not frozen again", () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    assert.deepEqual(steps(q.next(1, graph(), at)), [T1, T2, T3]);
    q.progress(1, T1, { state: 'done' }, at);
    q.progress(1, T2, { state: 'done', pr: 42 }, at);
    q.progress(1, T3, { state: 'done' }, at);
    settle(q, 1);
    const r = q.next(1, graph(), at);
    assert.equal(r.frozen, false);
    assert.match(r.note, /a:F-001-T02 taken by Q-01 batch 1, PR #42/);
    assert.deepEqual(
      q.stuckNow(1, graph(), at)!.map((s) => s.kind),
      ['queue', 'pr', 'queue'],
      'the queue waits, and its stuck card says why',
    );
  });

  it('a step with a job running in another queue is left out, and the note says so', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    q.freeze(3, [T1], at);
    const r = q.next(1, graph(), at);
    assert.deepEqual(steps(r), [T2, T3]);
    assert.match(r.note, /a:F-001-T01 taken by Q-03 batch 1 \(open\)/);
  });

  it("a step an open PR names (its title or branch, or its record's prs) is left out, and the note names the PR", () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const nodes = graph().map((n) => (n.id === T3 ? { ...n, prs: [{ number: 51, state: 'OPEN', ci: null }] } : n));
    const r = q.next(1, nodes, at, new Map(), [], new Map(), new Map([[T1, 2042]]));
    assert.deepEqual(steps(r), [T2]);
    assert.match(r.note, /a:F-001-T01 taken: open PR #2042 names it/);
    assert.match(r.note, /a:F-001-T03 taken: open PR #51 names it/);
  });

  it('a step whose done PR closed unmerged, or with none of these, is frozen as before', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    q.freeze(2, [T1], at);
    q.progress(2, T1, { state: 'done', pr: 7 }, at);
    settle(q, 2);
    const nodes = graph().map((n) => (n.id === T1 ? { ...n, prs: [{ number: 7, state: 'closed', ci: null }] } : n));
    const r = q.next(1, nodes, at);
    assert.deepEqual(steps(r), [T1, T2, T3]);
    assert.doesNotMatch(r.note, /taken/);
  });
});

describe('B-445-T08 a queue job PR written back to its done row frees the step once closed unmerged', () => {
  it('held while the PR is open, free at the next freeze once it closed', () => {
    // A next() that freezes starts a batch, so each state gets its own store.
    const frozenWith = (state: string) => {
      const q = new QueueStore(new DatabaseSync(':memory:'));
      q.freeze(2, [T1], at);
      const claim = q.grants.claimJob({ queue: 2, batch: 1, step: T1, runner: 'r', model: 'm', round: 1 });
      q.grants.setJobId(claim, 'f-001-t01-0123abcd');
      q.progress(2, T1, { state: 'done', note: 'NERV opens the PR' }, at);
      settle(q, 2);
      q.jobPr('f-001-t01-0123abcd', 7);
      const nodes = graph().map((n) =>
        n.id === T1 ? { ...n, prs: [{ number: 7, state, ci: null }] } : n,
      ) as WorkGraphNode[];
      return steps(q.next(1, nodes, at));
    };
    assert.deepEqual(frozenWith('open'), [T2, T3]);
    assert.deepEqual(frozenWith('closed'), [T1, T2, T3]);
  });
});

describe('B-445-T06 a skip holds in every queue while its reason holds', () => {
  /** Q-01 freezes T1 from the graph; its job skips it through the CLI (no graph at hand) before the supervisor looks. */
  function skippedByJob() {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    q.next(1, [node(T1, 1)], at);
    q.progress(1, T1, { state: 'skipped', note: 'too big for one job' }, at);
    settle(q, 1);
    return q;
  }

  it('the same queue does not take it again a minute later', () => {
    const q = skippedByJob();
    const r = q.next(1, graph(), at);
    assert.deepEqual(steps(r), [T2, T3]);
    assert.match(r.note, /a:F-001-T01 not carried: skipped \(too big for one job\), unchanged since/);
  });

  it('another queue does not take it, two batches later', () => {
    const q = skippedByJob();
    q.freeze(1, [T2], at);
    q.progress(1, T2, { state: 'done', pr: 9 }, at);
    settle(q, 1);
    q.freeze(1, [T3], at);
    q.progress(1, T3, { state: 'done', pr: 10 }, at);
    settle(q, 1);
    assert.equal(q.next(2, graph(), at).frozen, false);
  });

  it('the freeze note names the earlier skip in another queue', () => {
    const q = skippedByJob();
    const r = q.next(2, graph(), at);
    assert.deepEqual(steps(r), [T2, T3]);
    assert.match(r.note, /a:F-001-T01 skipped in Q-01 batch 1 \(too big for one job\), unchanged since/);
  });

  it('a change in its record since the skip frees it', () => {
    const q = skippedByJob();
    const changed = graph().map((n) => (n.id === T1 ? { ...n, title: 'a:F-001-T01, split', agentHours: 0.25 } : n));
    assert.deepEqual(steps(q.next(1, changed, at)), [T1, T2, T3]);
  });
});
