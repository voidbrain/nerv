// F-185-T22 (owner 2026-12-12, "ok fixes"): Queue A batch 40 froze two steps whose Bricks prerequisites were merged
// but in no published release, so both were skipped and carried. A prerequisite in a library repository (one that
// tags its releases) counts as met only once its latest release tag carries the prerequisite's merged code.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { freezeBatch } from '../src/queues.ts';
import { QueueStore } from '../src/queue-store.ts';
import { ReleaseReader } from '../src/released-prerequisites.ts';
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

/**
 * A fake GitHub CLI: bricks tags v0.9.0 and v0.10.0 (v0.11.0 once `tag.next` is set); B-041-T01's code PR is in
 * v0.10.0, B-044-T01's is not; coder is no voidbrain repository (404); coord tags nothing. Each call may move `clock`.
 */
function fakeGh(calls: string[][], tag = { next: false }, clock = { now: 0, step: 0 }) {
  return async (args: string[]): Promise<string> => {
    calls.push(args);
    clock.now += clock.step;
    const a = args.join(' ');
    if (a.startsWith('api repos/voidbrain/bricks/tags'))
      return JSON.stringify([{ name: 'v0.9.0' }, { name: 'v0.10.0' }, ...(tag.next ? [{ name: 'v0.11.0' }] : [])]);
    if (a.startsWith('api repos/voidbrain/coord/tags')) return '[]';
    if (a.startsWith('api repos/voidbrain/coder/tags'))
      throw Object.assign(new Error('gh failed'), { stderr: 'gh: Not Found (HTTP 404)' });
    if (a.startsWith('pr list --repo voidbrain/bricks') && a.includes('B-041-T01'))
      return JSON.stringify([
        {
          number: 1,
          title: 'Queue B batch 18: B-041-T01 river',
          headRefName: 'queue-b/batch-18',
          mergeCommit: { oid: 'aaa' },
          files: [{ path: 'src/river.ts' }],
        },
        // A records-only PR after the release ships nothing.
        {
          number: 2,
          title: 'docs: sweep B-041-T01',
          headRefName: 'sweep',
          mergeCommit: { oid: 'ccc' },
          files: [{ path: 'docs/work/tasks/B-041-T01.json' }],
        },
        // The search's loose match (it found "F-041"): it does not name the step, so it is not the step's PR.
        {
          number: 4,
          title: 'docs(F-041, F-040-T01): river scroll',
          headRefName: 'docs/morning',
          mergeCommit: { oid: 'ddd' },
          files: [{ path: 'src/x.ts' }],
        },
        {
          number: 6,
          title: 'B-041-T010 another step',
          headRefName: 'x',
          mergeCommit: { oid: 'eee' },
          files: [{ path: 'src/y.ts' }],
        },
      ]);
    if (a.startsWith('pr list --repo voidbrain/bricks') && a.includes('B-044-T01'))
      // Named only by its branch.
      return JSON.stringify([
        {
          number: 3,
          title: 'planner chip time',
          headRefName: 'work/b-044-t01',
          mergeCommit: { oid: 'bbb' },
          files: [{ path: 'src/chip.ts' }],
        },
      ]);
    if (a === 'api repos/voidbrain/bricks/compare/v0.10.0...aaa --jq .status') return 'behind\n';
    if (a === 'api repos/voidbrain/bricks/compare/v0.10.0...bbb --jq .status') return 'ahead\n';
    if (a === 'api repos/voidbrain/bricks/compare/v0.11.0...bbb --jq .status') return 'behind\n';
    if (a === 'api repos/voidbrain/bricks/compare/v0.11.0...aaa --jq .status') return 'behind\n';
    throw new Error(`unexpected gh ${a}`);
  };
}

describe('F-185-T22 a prerequisite in a library counts once a release carries it', () => {
  const nodes = [
    node('nerv:F-001-T01', 1, ['bricks:B-041-T01']),
    node('nerv:F-001-T02', 2, ['bricks:B-044-T01']),
    node('nerv:F-001-T03', 3, ['coord:F-009-T01', 'coder:F-002-T01', 'nerv:F-000-T01']),
  ];
  const B044 = 'bricks:B-044-T01 is merged (#3) but in no published release of bricks (latest v0.10.0)';

  it('names the merged prerequisites no published release carries, by the PRs that name the step exactly', async () => {
    const calls: string[][] = [];
    const unreleased = await new ReleaseReader(fakeGh(calls)).unreleased(nodes);
    // #4 and #6 do not name B-041-T01 (a loose search match, a longer ID): they never block it; #3 names B-044-T01 by branch.
    assert.deepEqual([...unreleased], [['bricks:B-044-T01', B044]]);
    assert.ok(!calls.some((c) => c.join(' ').includes('...ddd') || c.join(' ').includes('...eee')));
    assert.ok(!calls.some((c) => c.join(' ').includes('nerv')), 'a prerequisite in the same repository is not asked');
    const none: string[][] = [];
    await new ReleaseReader(fakeGh(none)).unreleased([node('nerv:F-002-T01', 1, ['nerv:F-000-T01'])]);
    assert.deepEqual(none, []);
    // gh fails: the prerequisite is not counted as released, and the reason says why.
    const failing = await new ReleaseReader(async () => {
      throw new Error('gh: offline');
    }).unreleased([nodes[0]!]);
    assert.match(failing.get('bricks:B-041-T01')!, /releases of bricks cannot be read: gh: offline/);
  });

  it('a repository GitHub does not know (404) tags no release: its prerequisites count on merge', async () => {
    const unreleased = await new ReleaseReader(fakeGh([])).unreleased([nodes[2]!]);
    assert.deepEqual([...unreleased], []);
  });

  it('keeps what it read across freezes until the latest tag or the PR set changes, and caps its reads', async () => {
    const calls: string[][] = [];
    const tag = { next: false };
    const clock = { now: 0, step: 0 };
    const reader = new ReleaseReader(fakeGh(calls, tag, clock), { now: () => clock.now });
    await reader.unreleased(nodes);
    const first = calls.length;
    assert.deepEqual([...(await reader.unreleased(nodes))], [['bricks:B-044-T01', B044]]);
    assert.equal(calls.length, first, 'a second freeze soon after reads nothing again');
    // After the tags and PR lists go stale, a new tag is read and B-044-T01's compare runs against it.
    clock.now += 11 * 60_000;
    tag.next = true;
    assert.deepEqual([...(await reader.unreleased(nodes))], []);
    assert.ok(calls.some((c) => c.join(' ').includes('compare/v0.11.0...bbb')));
    const compares = calls.filter((c) => c.join(' ').includes('compare/v0.10.0...aaa')).length;
    assert.equal(compares, 1, 'a compare of a tag and a commit is read once');
    // A cap on reads, and a deadline: each read here takes 15 s; after 30 s the rest is not checked this freeze.
    const slow = { now: 0, step: 15_000 };
    const capped = await new ReleaseReader(fakeGh([], { next: false }, slow), { now: () => slow.now }).unreleased(
      nodes,
    );
    assert.match(capped.get('bricks:B-044-T01')!, /not checked in this freeze: GitHub reads took too long/);
    const few: string[][] = [];
    const limited = await new ReleaseReader(fakeGh(few), { maxCalls: 2 }).unreleased(nodes);
    assert.equal(few.length, 2);
    assert.match(limited.get('bricks:B-044-T01')!, /not checked in this freeze: 2 GitHub reads/);
  });

  it('the freeze leaves out a step that waits on an unreleased change and says why', async () => {
    const unreleased = await new ReleaseReader(fakeGh([])).unreleased(nodes);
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
    const r = q.next(1, nodes, at, await new ReleaseReader(fakeGh([])).unreleased(nodes));
    assert.ok(!r.batch!.steps.some((s) => s.step === 'nerv:F-001-T02'));
    assert.match(r.note, /nerv:F-001-T02 not carried: bricks:B-044-T01 is merged \(#3\)/);
  });
});
