// B-445-T04 across the join: a skip marked in a real QueueStore from the supervisor's graph (seeOpen, then the queue
// job's skip with no graph at hand), served by GET /api/live-index/queue-batches through makeServer, and read by the
// River with the graph it receives from GET /api/live-index/graph (the open part first, then the done part merged in).
// The mark the browser computes must equal the saved one, so the skipped step is held and not forecast again; once
// something changed for the step, it is forecast again. Invented steps only.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { heldSkipSteps, riverPlan } from '../src/batch-river.ts';
import {
  mergeWorkGraphParts,
  metPrerequisites,
  type LiveIndexGraphView,
  type WorkGraphData,
  type WorkGraphNode,
} from '../src/live-index.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const node = (id: string, over: Partial<WorkGraphNode> = {}): WorkGraphNode => ({
  id: 'alpha:' + id,
  repo: 'alpha',
  stepId: id,
  parent: null,
  kind: 'step',
  title: 'Step ' + id,
  lane: 'agent',
  runner: null,
  areas: [],
  area: 'misc',
  areaRank: null,
  pinned: false,
  block: null,
  placement: null,
  ownerKind: null,
  remainingHours: 2,
  agentHours: 4,
  ownerHours: null,
  estimate: 4,
  estimateMissing: false,
  actualHours: null,
  status: 'planned',
  state: 'available',
  source: { repo: 'alpha', file: null, commit: null, url: null },
  slack: null,
  earliestStart: null,
  earliestStartAtLeast: false,
  implementedOn: null,
  closedOn: null,
  notBefore: null,
  prs: [],
  category: null,
  agentReady: true,
  claim: null,
  onCriticalPath: false,
  dependsOn: [],
  unlocks: [],
  mustFollow: [],
  mustPrecede: [],
  ...over,
});

// S01 waits on a landed prerequisite (D01, done) and has a PR; the rest of the order fills the batches.
const graphOf = (s01: Partial<WorkGraphNode> = {}): WorkGraphData => {
  const nodes = [
    node('D01', { state: 'done', status: 'closed', remainingHours: 0, closedOn: '2030-01-06' }),
    node('S01', { placement: 1, dependsOn: ['alpha:D01'], prs: [{ number: 7, state: 'open', ci: null }], ...s01 }),
    ...Array.from({ length: 12 }, (_, i) => node('S' + String(i + 2).padStart(2, '0'), { placement: i + 2 })),
  ];
  return {
    nodes,
    edges: [{ from: 'alpha:D01', to: 'alpha:S01', crossRepo: false }],
    criticalPath: [],
    totalHours: 0,
    partial: false,
    gaps: {} as WorkGraphData['gaps'],
    problems: [],
    facets: { repos: ['alpha'], lanes: ['agent'], areas: ['misc'] },
    goal: null,
    repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    sourceProblems: [],
    records: [],
  };
};

// The index's answer as coordinator:B-030-T02 pages it: the whole graph, or one part with the edges into its nodes
// (a met edge names a done prerequisite by its title).
function served(graph: WorkGraphData, part?: 'open' | 'done'): LiveIndexGraphView {
  const ready = { state: 'ready' as const, screen: 'index', snapshot: null, unknown: [] };
  if (!part) return { ...ready, graph };
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const nodes = graph.nodes.filter((n) => (n.state === 'done') === (part === 'done'));
  const mine = new Set(nodes.map((n) => n.id));
  const edges = graph.edges
    .filter((e) => mine.has(e.to))
    .map((e) => {
      const met = byId.get(e.from)?.state === 'done';
      return met ? { ...e, met, title: byId.get(e.from)!.title } : { ...e, met };
    });
  return { ...ready, part, graph: { ...graph, nodes, edges } };
}

test('B-445-T04 across the join: the skip the supervisor marked is held by the River, and freed once it changed', async () => {
  let graph = graphOf();
  const store = new Store(':memory:');
  const liveIndexGraph = async (_q?: unknown, part?: 'open' | 'done') => served(graph, part);
  Object.assign(store, { liveIndexGraph });
  const q = store.queues();
  q.freeze(1, ['alpha:S01', 'alpha:S02'], new Date('2030-01-07T09:00:00Z'));
  // The supervisor's pass reads the whole graph (runtime: liveIndexGraph() with no part) and marks the open steps;
  // the queue job then skips S01 with no graph at hand, so the skip takes that mark.
  const whole = await liveIndexGraph();
  q.seeOpen(whole.state === 'ready' ? whole.graph.nodes : []);
  q.progress(1, 'alpha:S01', { state: 'skipped', note: 'invented owner check' }, new Date('2030-01-07T10:00:00Z'));

  const token = 'k'.repeat(32);
  const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  const port = (server.address() as AddressInfo).port;
  const get = async (path: string) =>
    (await (
      await fetch(`http://127.0.0.1:${port}/api/${path}`, { headers: { authorization: 'Bearer ' + token } })
    ).json()) as never;
  // What the River does: the open part, then the done part merged in (live-index-card readGraph, readDone).
  const browser = async () => {
    const open = (await get('live-index/graph?part=open')) as Extract<LiveIndexGraphView, { state: 'ready' }>;
    const done = (await get('live-index/graph?part=done')) as Extract<LiveIndexGraphView, { state: 'ready' }>;
    const batches = (await get('live-index/queue-batches')) as {
      batches: { queue: number; steps: { step: string; state: string; note: string | null }[] }[];
      skipMarks: { step: string; mark: string }[];
    };
    return { open: open.graph, merged: mergeWorkGraphParts([open.graph, done.graph]), batches };
  };
  const forecastAfterRunning = (
    nodes: readonly WorkGraphNode[],
    held: ReadonlySet<string>,
    b: Awaited<ReturnType<typeof browser>>['batches'],
  ) =>
    riverPlan(nodes, {
      queues: 2,
      rounds: 3,
      current: new Map(b.batches.map((x) => [x.queue, x.steps.map((s) => ({ ...s, note: s.note ?? undefined }))])),
      heldSkips: held,
    })
      .filter((p) => p.id !== 'q1-b1')
      .flatMap((p) => p.steps.map((s) => s.id));
  // As the River reads it: its nodes, and the done prerequisites the open part names only by their met edges.
  const heldIn = (g: WorkGraphData, marks: { step: string; mark: string }[]) =>
    heldSkipSteps(marks, new Map(g.nodes.map((n) => [n.id, n])), new Set(metPrerequisites(g).keys()));
  try {
    const first = await browser();
    assert.equal(first.batches.skipMarks.length, 1, 'the marked skip is served');
    for (const [name, g] of [
      ['merged graph', first.merged],
      ['open part alone, before the done part arrives', first.open],
    ] as const) {
      const held = heldIn(g, first.batches.skipMarks);
      assert.deepEqual([...held], ['alpha:S01'], `${name}: the browser's mark equals the saved one`);
      assert.ok(
        !forecastAfterRunning(g.nodes, held, first.batches).includes('alpha:S01'),
        `${name}: not forecast again`,
      );
    }
    // Something changed for the step (its PR merged): the skip no longer holds and the forecast takes it again.
    graph = graphOf({ prs: [{ number: 7, state: 'merged', ci: null }] });
    const changed = await browser();
    const held = heldIn(changed.merged, changed.batches.skipMarks);
    assert.deepEqual([...held], [], 'a changed mark holds nothing');
    assert.deepEqual([...heldIn(changed.open, changed.batches.skipMarks)], [], 'nor on the open part alone');
    assert.ok(forecastAfterRunning(changed.merged.nodes, held, changed.batches).includes('alpha:S01'));
  } finally {
    await new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
    store.close();
  }
});
