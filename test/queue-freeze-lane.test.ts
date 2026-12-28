// F-223-T11: a queue's freeze never takes a step a live lane holds (found in the review of #2262), so a lane and a queue
// never run the same step. Invented steps only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { Lanes, stepPaths } from '../src/lanes.ts';
import { SDK_MODELS } from '../src/claude-sdk-runner.ts';
import { QueueStore } from '../src/queue-store.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const at = new Date('2030-01-07T09:00:00Z');
const T1 = 'a:F-001-T01';
const T2 = 'a:F-001-T02';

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

const nodes = () => [node(T1, 1), node(T2, 2)];

describe('F-223-T11 a freeze leaves out the steps a live lane holds', () => {
  it('a step an active or waiting lane names is left out, and the note says a lane holds it', () => {
    const db = new DatabaseSync(':memory:');
    const lanes = new Lanes(db);
    lanes.propose(
      {
        refs: [{ repo: 'a', step: 'F-001-T01', blobs: { [stepPaths('F-001-T01')[0]!]: 'abc' } }],
        model: SDK_MODELS[0],
        capUsd: 1,
        until: new Date('2030-01-08T09:00:00Z'),
      },
      { allowlist: ['a'], dayUsd: 5 },
      at,
    );
    const held = lanes.held(at);
    assert.deepEqual(held, [T1]);
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const r = q.next(1, nodes(), at, new Map(), [], new Map(), new Map(), new Map(), false, null, new Set(held));
    assert.deepEqual(
      r.batch?.steps.map((s) => s.step),
      [T2],
    );
    assert.match(r.note, /a:F-001-T01 taken: a lane holds it/);
  });

  it('a lane that held nothing leaves the freeze as it was', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const r = q.next(1, nodes(), at);
    assert.deepEqual(
      r.batch?.steps.map((s) => s.step),
      [T1, T2],
    );
  });
});
