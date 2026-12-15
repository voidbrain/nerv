// F-185-T22 (owner 2026-12-12, "ok fixes"): Queue A batch 40 froze two steps whose Bricks prerequisites were merged
// but in no published release, so both were skipped and carried. A prerequisite in a library repository (one that
// tags its releases) counts as met only once its latest release tag carries the prerequisite's merged code.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { freezeBatch } from '../src/queues.ts';
import { QueueStore } from '../src/queue-store.ts';
import { unreleasedPrerequisites } from '../src/released-prerequisites.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const at = new Date('2030-01-07T09:00:00Z');

function node(id: string, placement: number, dependsOn: string[] = []): WorkGraphNode {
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
    remainingHours: 1,
    agentHours: 1,
    ownerHours: null,
    estimate: 1,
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
    dependsOn,
    unlocks: [],
    mustFollow: [],
    mustPrecede: [],
  };
}

/** A fake GitHub CLI: bricks tags v0.9.0 and v0.10.0; B-041-T01's code PR is in v0.10.0, B-044-T01's is not. */
function fakeGh(calls: string[][]) {
  return async (args: string[]): Promise<string> => {
    calls.push(args);
    const a = args.join(' ');
    if (a.startsWith('api repos/voidbrain/bricks/tags'))
      return JSON.stringify([{ name: 'v0.9.0' }, { name: 'v0.10.0' }]);
    if (a.startsWith('api repos/voidbrain/coord/tags')) return '[]';
    if (a.startsWith('pr list --repo voidbrain/bricks') && a.includes('B-041-T01'))
      return JSON.stringify([
        { number: 1, mergeCommit: { oid: 'aaa' }, files: [{ path: 'src/river.ts' }] },
        // A records-only PR after the release ships nothing.
        { number: 2, mergeCommit: { oid: 'ccc' }, files: [{ path: 'docs/work/tasks/B-041-T01.json' }] },
      ]);
    if (a.startsWith('pr list --repo voidbrain/bricks') && a.includes('B-044-T01'))
      return JSON.stringify([{ number: 3, mergeCommit: { oid: 'bbb' }, files: [{ path: 'src/chip.ts' }] }]);
    if (a === 'api repos/voidbrain/bricks/compare/v0.10.0...aaa --jq .status') return 'behind\n';
    if (a === 'api repos/voidbrain/bricks/compare/v0.10.0...bbb --jq .status') return 'ahead\n';
    throw new Error(`unexpected gh ${a}`);
  };
}

describe('F-185-T22 a prerequisite in a library counts once a release carries it', () => {
  const nodes = [
    node('nerv:F-001-T01', 1, ['bricks:B-041-T01']),
    node('nerv:F-001-T02', 2, ['bricks:B-044-T01']),
    node('nerv:F-001-T03', 3, ['coord:F-009-T01', 'nerv:F-000-T01']),
  ];

  it('names the merged prerequisites no published release carries, asking nothing when no step crosses repositories', async () => {
    const calls: string[][] = [];
    const unreleased = await unreleasedPrerequisites(nodes, fakeGh(calls));
    assert.deepEqual(
      [...unreleased],
      [['bricks:B-044-T01', 'bricks:B-044-T01 is merged (#3) but in no published release of bricks (latest v0.10.0)']],
    );
    assert.ok(!calls.some((c) => c.join(' ').includes('nerv')), 'a prerequisite in the same repository is not asked');
    const none: string[][] = [];
    await unreleasedPrerequisites([node('nerv:F-002-T01', 1, ['nerv:F-000-T01'])], fakeGh(none));
    assert.deepEqual(none, []);
    // gh fails: the prerequisite is not counted as released, and the reason says why.
    const failing = await unreleasedPrerequisites([nodes[0]!], async () => {
      throw new Error('gh: offline');
    });
    assert.match(failing.get('bricks:B-041-T01')!, /releases of bricks cannot be read: gh: offline/);
  });

  it('the freeze leaves out a step that waits on an unreleased change and says why', async () => {
    const unreleased = await unreleasedPrerequisites(nodes, fakeGh([]));
    assert.deepEqual(freezeBatch(nodes, { taken: new Set(), unreleased: new Set(unreleased.keys()) }), [
      'nerv:F-001-T01',
      'nerv:F-001-T03',
    ]);
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const r = q.next(1, nodes, at, unreleased);
    assert.deepEqual(
      r.batch!.steps.map((s) => s.step),
      ['nerv:F-001-T01', 'nerv:F-001-T03'],
    );
    assert.match(
      r.note,
      /nerv:F-001-T02 not ready: bricks:B-044-T01 is merged \(#3\) but in no published release of bricks/,
    );
  });

  it('a skipped step whose prerequisite is still unreleased is not carried', async () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    q.freeze(1, ['nerv:F-001-T02'], at);
    q.progress(1, 'nerv:F-001-T02', { state: 'skipped', note: 'Bricks not released' }, at);
    q.sweep(1, 'skipped', 'nothing landed', at);
    q.report(1, 'Landed: none\nFailed: none\nWaiting on the owner: none\nNext batch: x', at);
    const r = q.next(1, nodes, at, await unreleasedPrerequisites(nodes, fakeGh([])));
    assert.ok(!r.batch!.steps.some((s) => s.step === 'nerv:F-001-T02'));
    assert.match(r.note, /nerv:F-001-T02 not carried: bricks:B-044-T01 is merged \(#3\)/);
  });
});
