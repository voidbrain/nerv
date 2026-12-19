// B-445-T02: a queue froze steps whose work was already merged as full coding jobs. Seen 2026-12-17: B-441-T03 got three
// job runs (#1906, #1914 and one more) before it was skipped as too big; F-238-T03 was mostly done by #1916 while its
// record still said planned. A freeze now looks for a merged PR or a main commit that names the step (alone, or inside a
// broader change) and freezes such a step as a short "verify and close" check; a step with no such evidence is frozen
// as a normal job. Invented steps only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { QueueStore } from '../src/queue-store.ts';
import { shippedSteps } from '../src/queues.ts';

const T3 = 'a:B-001-T03';
const T4 = 'a:B-001-T04';
const T5 = 'a:B-001-T05';
const at = new Date('2030-01-08T10:00:00Z');

function node(id: string, placement: number): WorkGraphNode {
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
  };
}

const SOURCES = [
  { repo: 'a', ref: 'PR #7', text: 'B-001-T03: first part of the check' },
  { repo: 'a', ref: 'PR #8', text: 'Merge train: B-001-T09, B-001-T04 and the docs sweep' },
  { repo: 'b', ref: 'PR #3', text: 'B-001-T05 in another repository' },
  { repo: 'a', ref: 'commit 1a2b3c4', text: 'B-001-T050 is a different step' },
];

describe('B-445-T02 shippedSteps', () => {
  it('finds a step a merged PR or main commit names, alone and inside a broader change', () => {
    const found = shippedSteps([T3, T4, T5], SOURCES);
    assert.equal(found.get(T3), 'PR #7');
    assert.equal(found.get(T4), 'PR #8');
  });

  it('finds nothing for a step no source names, one in another repository, or one with a longer ID', () => {
    const found = shippedSteps([T5], SOURCES);
    assert.equal(found.size, 0);
  });
});

describe('B-445-T02 the freeze', () => {
  it('freezes a step with shipped work as verify-and-close, and a step with none as a normal job', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const nodes = [node(T3, 1), node(T4, 2), node(T5, 3)];
    const shipped = shippedSteps([T3, T4, T5], SOURCES);
    const { batch } = q.next(1, nodes, at, new Map(), [], shipped);
    const brief = (id: string) => batch!.steps.find((s) => s.step === id)?.brief;
    assert.match(brief(T3)!, /^verify and close: PR #7 names it/);
    assert.match(brief(T4)!, /^verify and close: PR #8 names it/);
    assert.equal(brief(T5), undefined);
    // B-445 review of #2011: a PR body that only mentions a step must not close unfinished work.
    assert.match(brief(T3)!, /confirm every acceptance item is on main; do whatever is not/);
  });

  it('freezes every step as a normal job when no evidence is given', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const { batch } = q.next(1, [node(T3, 1), node(T4, 2)], at);
    assert.deepEqual(
      batch!.steps.map((s) => s.brief),
      [undefined, undefined],
    );
  });
});
