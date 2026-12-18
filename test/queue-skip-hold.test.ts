// B-445-T01: a queue froze again the steps its last batch skipped. Seen 2026-12-17/18: queue 1 froze B-441-T03/T04/T05
// in batches 31, 32 and 33 (skipped each time: too big, an owner check, a draft PR) and F-185-T35 in 34 and 35; on
// 2026-12-18 queue 1 froze F-238-T03 again right after skipping it ("Bricks first"), and each freeze paid for an API job.
// A skipped step now stays out of the queue's freezes until something changes for it: its record, a prerequisite, a
// linked PR, or the owner names it on the queue's run. A step done with its PR still open stays out as before (B-435).
// Invented steps only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { QueueStore } from '../src/queue-store.ts';

const REPORT = 'Landed: none\nFailed: none\nWaiting on the owner: none\nNext batch: next';
const T3 = 'a:B-001-T03';
const T4 = 'a:B-001-T04';
const T5 = 'a:B-001-T05';
const T6 = 'a:B-001-T06';
const T7 = 'a:B-001-T07';
const PRE = 'a:B-001-T01';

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

/** Queue 1's batch 31 (the 2026-12-17 shape): three steps skipped for reasons in their records, one done in PR #7. */
function batch31(opts: { db?: DatabaseSync; noMark?: boolean; edit?: (n: WorkGraphNode[]) => WorkGraphNode[] } = {}) {
  const q = new QueueStore(opts.db ?? new DatabaseSync(':memory:'));
  let clock = new Date('2030-01-08T10:00:00Z');
  const tick = () => (clock = new Date(clock.getTime() + 60_000));
  const base = [
    node(PRE, 1, { status: 'implemented', remainingHours: 0, agentReady: false }),
    node(T3, 2),
    node(T4, 3),
    node(T5, 4, { dependsOn: [PRE] }),
    node(T6, 5),
    node(T7, 6),
  ];
  const nodes = opts.edit ? opts.edit(base) : base;
  q.freeze(1, [T3, T4, T5, T6], clock);
  // Review of #1951: the skip is marked when it is made, from the graph as it is then.
  const seen = opts.noMark ? undefined : nodes;
  q.progress(1, T3, { state: 'skipped', note: 'too big for one job' }, tick(), seen);
  q.progress(1, T4, { state: 'skipped', note: 'needs an owner check' }, tick(), seen);
  q.progress(1, T5, { state: 'skipped', note: 'Bricks first' }, tick(), seen);
  q.progress(1, T6, { state: 'done', pr: 7 }, tick());
  const close = () => {
    q.sweep(1, 'skipped', 'invented', tick());
    q.report(1, REPORT, tick());
  };
  close();
  /** Asks for the next batch; a frozen one is closed at once, its steps done in open PRs (held, B-435). */
  let pr = 100;
  const next = (graph: WorkGraphNode[], named: string[] = []) => {
    const r = q.next(1, graph, tick(), new Map(), named);
    if (r.frozen) {
      for (const s of q.current(1)!.steps) q.progress(1, s.step, { state: 'done', pr: pr++ }, tick());
      close();
    }
    return r;
  };
  return { q, nodes, next, close, tick };
}

const frozen = (r: { frozen: boolean; batch: { steps: { step: string }[] } | null }) =>
  r.frozen ? r.batch!.steps.map((s) => s.step) : [];
const swap = (nodes: WorkGraphNode[], id: string, extra: Partial<WorkGraphNode>) =>
  nodes.map((n) => (n.id === id ? { ...n, ...extra } : n));

describe('B-445-T01 a skipped step stays out until something changes for it', () => {
  it('the next freeze takes neither the skipped steps nor the one done in an open PR, and says why', () => {
    const world = batch31();
    const { nodes, next } = world;
    const r = next(nodes);
    assert.deepEqual(frozen(r), [T7]);
    assert.match(r.note, /a:B-001-T03 not carried: skipped \(too big for one job\), unchanged since/);
    // Nor the batch after: an unchanged skip does not come back once its batch is no longer the latest.
    assert.equal(next(nodes).frozen, false);
    // The stuck card names each held skip with its reason.
    const { q } = world;
    assert.deepEqual(
      q.stuckNow(1, nodes, new Date('2030-01-08T13:00:00Z'))!.filter((r) => r.kind === 'skipped'),
      [
        { kind: 'skipped', step: T3, note: 'too big for one job', once: true },
        { kind: 'skipped', step: T4, note: 'needs an owner check', once: true },
        { kind: 'skipped', step: T5, note: 'Bricks first', once: true },
      ],
    );
  });

  it('a change in the step’s record frees it', () => {
    const { nodes, next } = batch31();
    next(nodes);
    assert.deepEqual(frozen(next(swap(nodes, T3, { title: 'a:B-001-T03, split', agentHours: 0.25 }))), [T3]);
  });

  it('a prerequisite that lands (verified, done) frees the step that waited on it', () => {
    const { nodes, next } = batch31();
    next(nodes);
    assert.deepEqual(frozen(next(swap(nodes, PRE, { state: 'done', status: 'done', agentReady: false }))), [T5]);
  });

  it('a linked PR that merges frees the step', () => {
    const { nodes: open, next } = batch31({
      edit: (n) => swap(n, T4, { prs: [{ number: 9, state: 'open', ci: null }] }),
    });
    next(open);
    assert.equal(next(open).frozen, false);
    assert.deepEqual(frozen(next(swap(open, T4, { prs: [{ number: 9, state: 'merged', ci: null }] }))), [T4]);
  });

  it('the owner freezing the step by hand frees it', () => {
    const { q, nodes, next } = batch31();
    next(nodes);
    q.freeze(1, [T4], new Date('2030-01-08T12:00:00Z'));
    q.progress(1, T4, { state: 'skipped', note: 'still needs the check' }, new Date('2030-01-08T12:01:00Z'), nodes);
    q.sweep(1, 'skipped', 'invented', new Date('2030-01-08T12:02:00Z'));
    q.report(1, REPORT, new Date('2030-01-08T12:03:00Z'));
    // Its new skip holds as the old one did.
    assert.equal(q.next(1, nodes, new Date('2030-01-08T12:04:00Z')).frozen, false);
  });

  it('frozen again after a change and skipped again, the new skip holds from the record as it is now', () => {
    const { q, nodes, next } = batch31();
    next(nodes);
    const changed = swap(nodes, T3, { title: 'a:B-001-T03, split' });
    const at = (m: number) => new Date(Date.parse('2030-01-08T12:00:00Z') + m * 60_000);
    assert.deepEqual(frozen(q.next(1, changed, at(0))), [T3]);
    q.progress(1, T3, { state: 'skipped', note: 'still too big' }, at(1), changed);
    q.sweep(1, 'skipped', 'invented', at(2));
    q.report(1, REPORT, at(3));
    assert.equal(q.next(1, changed, at(4)).frozen, false);
  });

  // Review of #1951, blocker: the mark was taken at the first freeze after the skip, so a prerequisite verified in
  // between left the step held for good.
  it('a prerequisite verified between the skip and the next freeze frees the step', () => {
    const { nodes, next } = batch31();
    assert.ok(frozen(next(swap(nodes, PRE, { state: 'done', status: 'done', agentReady: false }))).includes(T5));
  });

  it('an answer in the task file (the step no longer blocked, or ready again) frees it', () => {
    const blocked = { kind: 'decision', id: 'a:B-001-T03' } as unknown as WorkGraphNode['block'];
    const db = new DatabaseSync(':memory:');
    const q = new QueueStore(db);
    const graph = [node(T3, 1, { block: blocked })];
    q.freeze(1, [T3], new Date('2030-01-08T10:00:00Z'));
    q.progress(1, T3, { state: 'skipped', note: 'waits for an answer' }, new Date('2030-01-08T10:01:00Z'), graph);
    q.sweep(1, 'skipped', 'invented', new Date('2030-01-08T10:02:00Z'));
    q.report(1, REPORT, new Date('2030-01-08T10:03:00Z'));
    assert.equal(q.next(1, graph, new Date('2030-01-08T10:04:00Z')).frozen, false);
    assert.deepEqual(frozen(q.next(1, [node(T3, 1)], new Date('2030-01-08T10:05:00Z'))), [T3]);
  });

  it('naming the step on the queue’s run frees it once; skipped again unchanged, it waits for a change or a hand freeze', () => {
    const { q, nodes, next, tick, close } = batch31();
    assert.deepEqual(frozen(q.next(1, nodes, tick(), new Map(), [T4])).slice(0, 1), [T4]);
    for (const s of q.current(1)!.steps)
      q.progress(
        1,
        s.step,
        s.step === T4 ? { state: 'skipped', note: 'still needs the check' } : { state: 'done', pr: 50 },
        tick(),
        nodes,
      );
    close();
    assert.ok(!frozen(next(nodes, [T4])).includes(T4));
  });

  it('a hold is the solution’s: another queue does not freeze a step queue 1 holds', () => {
    const { q, nodes, tick, close } = batch31();
    // Queue 1 moves on two batches, so its own batch no longer holds the skips for the other queues (B-435).
    for (const step of ['a:B-002-T01', 'a:B-002-T02']) {
      q.freeze(1, [step], tick());
      q.progress(1, step, { state: 'done', pr: 60 }, tick());
      close();
    }
    const two = frozen(q.next(2, nodes, tick()));
    assert.ok(![T3, T4, T5].some((s) => two.includes(s)), two.join(', '));
  });

  it('a skip made with no mark (before this change, or never seen with a graph) does not hold', () => {
    const { nodes, next } = batch31({ noMark: true });
    assert.deepEqual(frozen(next(nodes)).slice(0, 3), [T3, T4, T5]);
  });
});
