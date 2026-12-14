// F-214-T02 the join: the index's work_graph parts (🚦 Coordinator:B-030-T02) → readLiveIndexGraph through the real
// tools process → GET /api/live-index/graph?part=… → the web's merge. Open first, page by page; done on its own; the
// whole answer from an index that does not know `part`. Invented steps only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fingerprint } from '../src/mcp.ts';
import { ProcessClient } from '../src/process-client.ts';
import {
  keepDoneNodes,
  mergeWorkGraphParts,
  metPrerequisites,
  readWorkGraphAnswer,
  type LiveIndexGraphView,
} from '../src/live-index.ts';
import { readLiveIndexGraph } from '../src/runtime-tools.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import {
  DONE_COUNT,
  OPEN_COUNT,
  WORK_GRAPH_TOOL,
  pageOf,
  partedGraph,
  partsIndex,
  type PartsIndex,
} from './fixtures/work-graph-parts.ts';

const TODAY = '2026-12-14';
/** Where the first open page ends, as the index pages it. */
const CURSOR = pageOf(partedGraph(TODAY), 'open').nextCursor;

describe('F-214-T02 merging the parts', () => {
  it('open pages then the done page give the whole answer, open nodes in the order they were drawn', () => {
    const whole = partedGraph(TODAY);
    const p1 = pageOf(whole, 'open');
    const p2 = pageOf(whole, 'open', p1.nextCursor!);
    const done = pageOf(whole, 'done');
    const open = mergeWorkGraphParts([readWorkGraphAnswer(p1), readWorkGraphAnswer(p2)]);
    assert.equal(open.nodes.length, OPEN_COUNT);
    assert.equal(open.records.length, 150, 'records come from the first open page');
    const all = mergeWorkGraphParts([open, readWorkGraphAnswer(done)]);
    const parsedWhole = readWorkGraphAnswer(whole);
    assert.deepEqual(
      all.nodes.map((n) => n.id),
      parsedWhole.nodes.map((n) => n.id),
    );
    // What was drawn keeps its order: the open nodes are a subsequence of the merged list in the same order.
    const openIds = open.nodes.map((n) => n.id);
    assert.deepEqual(
      all.nodes.filter((n) => n.state !== 'done').map((n) => n.id),
      openIds,
    );
    assert.deepEqual(
      all.edges.map((e) => `${e.from}>${e.to}`).sort(),
      parsedWhole.edges.map((e) => `${e.from}>${e.to}`).sort(),
    );
    // An edge from a done prerequisite says so and names it, for the open view before the done part arrives.
    const met = open.edges.find((e) => e.from === 'alpha:F-001-T01')!;
    assert.equal(met.met, true);
    assert.equal(met.title, 'Invented step alpha:F-001-T01');
    assert.equal(open.edges.find((e) => e.from === 'alpha:F-001-T02')!.met, false);
  });
});

describe('F-214-T02 the open view before the done part', () => {
  const whole = partedGraph(TODAY);
  const p1 = readWorkGraphAnswer(pageOf(whole, 'open'));
  const p2 = readWorkGraphAnswer(pageOf(whole, 'open', CURSOR!));
  const open = mergeWorkGraphParts([p1, p2]);

  it('knows a done prerequisite and its title from the met edge alone', () => {
    const met = metPrerequisites(open);
    assert.equal(met.size, DONE_COUNT, 'every done step that an open step waits on');
    assert.deepEqual(
      [met.get('alpha:F-001-T01')?.state, met.get('alpha:F-001-T01')?.title],
      ['done', 'Invented step alpha:F-001-T01'],
    );
    assert.equal(met.has('alpha:F-001-T02'), false, "an open prerequisite is the open part's node");
    const all = mergeWorkGraphParts([open, readWorkGraphAnswer(pageOf(whole, 'done'))]);
    assert.equal(metPrerequisites(all).size, 0, 'once the done part arrived, the nodes hold them');
  });

  it('a refresh keeps the drawn done steps until the done part is read again, and a step reopened is open', () => {
    const drawn = mergeWorkGraphParts([open, readWorkGraphAnswer(pageOf(whole, 'done'))]);
    const kept = keepDoneNodes(open, drawn);
    assert.equal(kept.nodes.length, OPEN_COUNT + DONE_COUNT);
    const reopened = { ...open, nodes: [...open.nodes, { ...drawn.nodes[0]!, state: 'available' as const }] };
    const k2 = keepDoneNodes(reopened, drawn);
    assert.equal(k2.nodes.find((n) => n.id === drawn.nodes[0]!.id)?.state, 'available');
    assert.equal(keepDoneNodes(open, null), open);
  });
});

describe('F-214-T02 the join: index parts → tools process → route', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  async function serve(index: PartsIndex) {
    const home = mkdtempSync(join(tmpdir(), 'nerv-parts-'));
    roots.push(home);
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        tools: {
          mcp: [{ id: 'coordinator', url: index.url }],
          grants: [
            {
              server: 'coordinator',
              tool: 'work_graph',
              effect: 'read',
              eva: '00',
              fingerprint: fingerprint(WORK_GRAPH_TOOL),
            },
          ],
        },
      }),
    );
    const tools = new ProcessClient(new URL('../src/tools-process.ts', import.meta.url), [home], 'tools', 30_000);
    const store = Object.assign(new Store(':memory:', undefined, { home }), {
      liveIndexGraph: (q: object, part?: 'open' | 'done') =>
        readLiveIndexGraph({ home, toolsProcess: () => tools }, q, part),
    });
    const token = 'p'.repeat(32);
    const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    const get = async (query: string) => {
      const res = await fetch(`${origin}/api/live-index/graph${query}`, {
        headers: { authorization: 'Bearer ' + token },
      });
      return { status: res.status, data: (await res.json()) as LiveIndexGraphView };
    };
    const close = async () => {
      await new Promise<void>((done) => {
        api.close(() => done());
        api.closeAllConnections();
      });
      await new Promise<void>((done) => {
        index.server.close(() => done());
        index.server.closeAllConnections();
      });
      await tools.close();
      store.close();
    };
    return { get, close };
  }

  it('reads the open part page by page without a done page, then the done part, then both merged', async () => {
    const index = await partsIndex({ today: TODAY });
    const { get, close } = await serve(index);
    try {
      const open = await get('?part=open');
      assert.equal(open.status, 200);
      assert.equal(open.data.state, 'ready');
      if (open.data.state !== 'ready') return;
      assert.equal(open.data.part, 'open');
      assert.equal(open.data.graph.nodes.length, OPEN_COUNT);
      assert.ok(open.data.graph.nodes.every((n) => n.state !== 'done'));
      assert.equal(open.data.graph.records.length, 150);
      assert.deepEqual(
        index.calls.map((c) => c.part),
        ['open', 'open'],
        'two open pages and no done page before the open part is answered',
      );
      assert.equal(index.calls[1]!.cursor, CURSOR);
      const met = open.data.graph.edges.find((e) => e.from === 'beta:F-001-T01')!;
      assert.deepEqual([met.met, met.title], [true, 'Invented step beta:F-001-T01']);

      const done = await get('?part=done');
      assert.equal(done.data.state, 'ready');
      if (done.data.state !== 'ready') return;
      assert.equal(done.data.part, 'done');
      assert.equal(done.data.graph.nodes.length, DONE_COUNT);
      assert.ok(done.data.graph.nodes.every((n) => n.state === 'done'));

      // The web's merge of what the route sent equals the whole graph.
      const merged = mergeWorkGraphParts([open.data.graph, done.data.graph]);
      const whole = readWorkGraphAnswer(partedGraph(TODAY));
      assert.deepEqual(
        merged.nodes.map((n) => n.id),
        whole.nodes.map((n) => n.id),
      );

      // Without a part, NERV's own readers (agenda, queues) get every node, read as parts.
      index.calls.length = 0;
      const all = await get('');
      assert.equal(all.data.state, 'ready');
      if (all.data.state !== 'ready') return;
      assert.equal(all.data.part, 'all');
      assert.equal(all.data.graph.nodes.length, OPEN_COUNT + DONE_COUNT);
      assert.deepEqual(
        index.calls.map((c) => c.part),
        ['open', 'open', 'done'],
      );

      for (const bad of ['?part=closed', '?part=all', '?cursor=alpha:F-001-T01'])
        assert.equal((await get(bad)).status, 400, bad);
    } finally {
      await close();
    }
  });

  it('starts the part again when the index rebuilt between pages', async () => {
    const index = await partsIndex({ today: TODAY });
    const { get, close } = await serve(index);
    try {
      index.rebuildBeforeNextPage();
      const open = await get('?part=open');
      assert.equal(open.data.state, 'ready');
      if (open.data.state !== 'ready') return;
      assert.equal(open.data.graph.nodes.length, OPEN_COUNT);
      assert.deepEqual(
        index.calls.map((c) => c.cursor ?? 'first'),
        ['first', CURSOR, 'first', CURSOR],
      );
    } finally {
      await close();
    }
  });

  it('reads both parts again when the index rebuilt between the open and the done part', async () => {
    const index = await partsIndex({ today: TODAY });
    const { get, close } = await serve(index);
    try {
      index.rebuildBeforeDone();
      const all = await get('');
      assert.equal(all.data.state, 'ready');
      if (all.data.state !== 'ready') return;
      assert.equal(all.data.graph.nodes.length, OPEN_COUNT + DONE_COUNT);
      assert.deepEqual(
        index.calls.map((c) => c.part),
        ['open', 'open', 'done', 'open', 'open', 'done'],
      );
    } finally {
      await close();
    }
  });

  it('falls back to the whole answer when the index does not know part, and says so', async () => {
    const index = await partsIndex({ today: TODAY, old: true });
    const { get, close } = await serve(index);
    try {
      const open = await get('?part=open');
      assert.equal(open.data.state, 'ready');
      if (open.data.state !== 'ready') return;
      assert.equal(open.data.part, 'all', 'the web reads no done part after a whole answer');
      assert.equal(open.data.graph.nodes.length, OPEN_COUNT + DONE_COUNT);
      assert.deepEqual(index.calls, [{ part: 'open' }, {}]);
    } finally {
      await close();
    }
  });
});
