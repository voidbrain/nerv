// F-160-T01: NERV reads the coordinator's work_graph tool across the join (CLI read grant -> tools process ->
// GET /api/live-index/graph) and pure layout tests for the Workshop SVG swimlane graph. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer, type LiveIndexGraphView, type WorkGraphNode } from '../src/live-index.ts';
import { Runtime } from '../src/runtime.ts';
import { staleOf } from '../src/live-index-cache.ts';
import { columnsFor, layoutList, layoutMatrix, layoutSituationTree } from '../web/src/work-graph-layout.ts';
import { makeBigGraph, BIG_NODE_COUNT } from './fixtures/big-work-graph.ts';

const READ_ONLY = { readOnlyHint: true, destructiveHint: false };
const LABEL = { type: 'string' };
const TOOLS = [
  {
    name: 'work_graph',
    description: 'Dependency graph of open work across repositories.',
    inputSchema: { type: 'object', properties: { repo: LABEL, lane: LABEL, area: LABEL, target: LABEL } },
    annotations: READ_ONLY,
  },
  {
    name: 'rebuild_now',
    description: 'Rebuilds the cache.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: false },
  },
];
const SNAPSHOT = '2026-12-01T10:00:00.000Z';
const src = (repo: string, file: string) => ({
  repo,
  file,
  commit: 'abc1234',
  url: `https://github.com/example/${repo}/blob/abc1234/${file}`,
});

const SAMPLE_GRAPH = {
  version: 1,
  snapshot: SNAPSHOT,
  unknown: [{ repo: 'gamma', message: 'HTTP 404' }],
  nodes: [
    {
      id: 'alpha:F-001-T01',
      repo: 'alpha',
      stepId: 'F-001-T01',
      parent: 'F-001',
      kind: 'step',
      title: 'Done prerequisite',
      lane: 'agent',
      runner: 'agent',
      areas: ['api'],
      area: 'misc',
      areaRank: null,
      pinned: false,
      block: null,
      earliestStart: null,
      earliestStartAtLeast: false,
      implementedOn: null,
      closedOn: null,
      notBefore: null,
      prs: [],
      category: null,
      agentReady: null,
      claim: null,
      placement: null,
      ownerKind: null,
      remainingHours: 0,
      agentHours: 0,
      ownerHours: null,
      estimate: 1,
      estimateMissing: false,
      actualHours: 1.25,
      status: 'closed',
      state: 'done',
      source: src('alpha', 'docs/work/tasks/F-001-T01.json'),
      slack: null,
      onCriticalPath: false,
      dependsOn: [],
      unlocks: ['alpha:F-001-T02'],
      mustFollow: [],
      mustPrecede: ['alpha:F-001-T02', 'beta:F-002-T01'],
    },
    {
      id: 'alpha:F-001-T02',
      repo: 'alpha',
      stepId: 'F-001-T02',
      parent: 'F-001',
      kind: 'step',
      title: 'Build API handler',
      lane: 'agent',
      runner: 'agent',
      areas: ['api', 'work-graph'],
      area: 'misc',
      areaRank: null,
      pinned: false,
      block: null,
      earliestStart: null,
      earliestStartAtLeast: false,
      implementedOn: null,
      closedOn: null,
      notBefore: null,
      prs: [],
      category: null,
      agentReady: null,
      claim: null,
      placement: null,
      ownerKind: null,
      remainingHours: 2,
      agentHours: 2,
      ownerHours: null,
      estimate: 2,
      estimateMissing: false,
      actualHours: null,
      status: 'planned',
      state: 'available',
      source: src('alpha', 'docs/work/tasks/F-001-T02.json'),
      slack: 0,
      onCriticalPath: true,
      dependsOn: ['alpha:F-001-T01'],
      unlocks: ['beta:F-002-T01'],
      mustFollow: ['alpha:F-001-T01'],
      mustPrecede: ['beta:F-002-T01'],
    },
    {
      id: 'beta:F-002-T01',
      repo: 'beta',
      stepId: 'F-002-T01',
      parent: 'F-002',
      kind: 'step',
      title: 'Review in browser',
      lane: 'owner',
      runner: 'owner',
      areas: ['ui'],
      area: 'misc',
      areaRank: null,
      pinned: false,
      block: null,
      earliestStart: null,
      earliestStartAtLeast: false,
      implementedOn: null,
      closedOn: null,
      notBefore: null,
      prs: [],
      category: null,
      agentReady: null,
      claim: null,
      placement: null,
      ownerKind: 'procedure',
      remainingHours: 0.5,
      agentHours: 0,
      ownerHours: 0.5,
      estimate: 0.5,
      estimateMissing: false,
      actualHours: null,
      status: 'planned',
      state: 'locked',
      source: src('beta', 'docs/work/tasks/F-002-T01.json'),
      slack: 0,
      onCriticalPath: true,
      dependsOn: ['alpha:F-001-T02'],
      unlocks: [],
      mustFollow: ['alpha:F-001-T01', 'alpha:F-001-T02'],
      mustPrecede: [],
    },
  ] satisfies WorkGraphNode[],
  edges: [
    { from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false },
    { from: 'alpha:F-001-T02', to: 'beta:F-002-T01', crossRepo: true },
  ],
  criticalPath: ['alpha:F-001-T02', 'beta:F-002-T01'],
  totalHours: 2.5,
  partial: true,
  gaps: { recordsWithoutSteps: [], missingEstimate: [], danglingPrerequisites: [], brokenChains: [] },
  problems: [{ kind: 'unreadable-repository', repo: 'gamma', message: 'gamma: HTTP 404' }],
  facets: { repos: ['alpha', 'beta'], lanes: ['agent', 'owner'], areas: ['api', 'ui', 'work-graph'] },
  goal: null,
};

async function fakeIndex() {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const body = (req: IncomingMessage) =>
    new Promise<string>((done) => {
      let raw = '';
      req.on('data', (d) => (raw += d)).on('end', () => done(raw));
    });
  const s: Server = createServer((req, res) => {
    void (async () => {
      if (req.url !== '/mcp' || req.method !== 'POST') {
        res.statusCode = 404;
        return res.end();
      }
      const m = JSON.parse(await body(req)) as {
        id?: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (m.id === undefined) {
        res.statusCode = 202;
        return res.end();
      }
      const json = (result: unknown) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
      };
      if (m.method === 'initialize')
        return json({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'index' } });
      if (m.method === 'tools/list') return json({ tools: TOOLS });
      const name = m.params!.name!;
      const args = m.params!.arguments ?? {};
      calls.push({ name, args });
      const a =
        args.repo === 'alpha'
          ? {
              ...SAMPLE_GRAPH,
              nodes: SAMPLE_GRAPH.nodes.filter((n) => n.repo === 'alpha'),
              edges: SAMPLE_GRAPH.edges.filter((e) => e.from.startsWith('alpha:') && e.to.startsWith('alpha:')),
            }
          : SAMPLE_GRAPH;
      json({ content: [{ type: 'text', text: JSON.stringify(a) }], structuredContent: a });
    })();
  });
  await new Promise<void>((done) => s.listen(0, '127.0.0.1', done));
  const { port } = s.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    calls,
    close: () =>
      new Promise<void>((done) => {
        s.close(() => done());
        s.closeAllConnections();
      }),
  };
}

function runCli(home: string, ...args: string[]): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      ['--experimental-strip-types', 'src/cli.ts', ...args],
      { env: { ...process.env, NERV_HOME: home } },
      (err, stdout, stderr) => done({ status: err && 'code' in err ? Number(err.code) : 0, stdout, stderr }),
    );
  });
}

test('F-160-T01: readWorkGraphAnswer parses contract v1, drops unsafe links and rejects unknown versions', () => {
  const g = readWorkGraphAnswer({
    ...SAMPLE_GRAPH,
    nodes: [
      { ...SAMPLE_GRAPH.nodes[0], source: { ...SAMPLE_GRAPH.nodes[0]!.source, url: 'javascript:alert(1)' } },
      SAMPLE_GRAPH.nodes[1],
    ],
  });
  assert.equal(g.snapshot, SNAPSHOT);
  assert.equal(g.nodes[0]!.source.url, null);
  assert.equal(g.nodes[1]!.onCriticalPath, true);
  assert.throws(() => readWorkGraphAnswer({ version: 2 }), /contract version 2/);
});

test('F-160-T01: CLI read grant + tools process + GET /api/live-index/graph across the join', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-wg-'));
  const idx = await fakeIndex();
  let r: Runtime | undefined;
  let server: Server | undefined;
  try {
    assert.equal((await runCli(home, 'init')).status, 0);
    r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    await r.ready();
    const tok = 't'.repeat(32);
    server = makeServer(r, tok);
    await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
    const { port } = server.address() as { port: number };
    const get = async (qs = '') => {
      const res = await fetch(`http://127.0.0.1:${port}/api/live-index/graph${qs}`, {
        headers: { authorization: 'Bearer ' + tok },
      });
      return { status: res.status, body: (await res.json()) as LiveIndexGraphView | { error: string } };
    };

    // 1. Not set up yet -> returns exact commands to run.
    const before = await get();
    assert.equal(before.status, 200);
    assert.equal((before.body as LiveIndexGraphView).state, 'not-set-up');

    // 2. Register coordinator; writing tool cannot be granted as read; grant work_graph as read.
    assert.equal((await runCli(home, 'tools', 'add', 'coordinator', idx.url)).status, 0);
    assert.notEqual((await runCli(home, 'tools', 'grant', 'coordinator/rebuild_now')).status, 0);
    assert.equal((await runCli(home, 'tools', 'grant', 'coordinator/work_graph')).status, 0);

    // 3. Ready graph with critical path, problem entry, source links, and optional filter.
    const ready = await get();
    assert.equal(ready.status, 200);
    const rv = ready.body as Extract<LiveIndexGraphView, { state: 'ready' }>;
    assert.equal(rv.state, 'ready');
    assert.equal(rv.snapshot, SNAPSHOT);
    assert.deepEqual(rv.graph.criticalPath, ['alpha:F-001-T02', 'beta:F-002-T01']);
    assert.equal(rv.graph.problems[0]!.repo, 'gamma');
    assert.equal(
      rv.graph.nodes[1]!.source.url,
      'https://github.com/example/alpha/blob/abc1234/docs/work/tasks/F-001-T02.json',
    );

    const filtered = await get('?repo=alpha');
    assert.equal(filtered.status, 200);
    assert.ok(
      (filtered.body as Extract<LiveIndexGraphView, { state: 'ready' }>).graph.nodes.every((n) => n.repo === 'alpha'),
    );

    // Unknown query param rejected.
    assert.equal((await get('?bogus=1')).status, 400);

    // 4. Index stopped -> never shown as empty work. F-196-T01 (deliberate): the last good graph, marked stale with
    // why; a filter never read before has no copy and is offline.
    await idx.close();
    const down = await get();
    assert.equal(down.status, 200);
    assert.deepEqual((down.body as { graph?: unknown }).graph, rv.graph);
    assert.match(staleOf(down.body)?.reason ?? '', /unreachable|could not be reached|did not answer/);
    assert.equal(((await get('?lane=never-read')).body as LiveIndexGraphView).state, 'offline');
  } finally {
    if (server) {
      server.close();
      server.closeAllConnections();
    }
    await r?.close();
    await idx.close().catch(() => {});
    rmSync(home, { recursive: true, force: true });
  }
});

// F-164-T53 changed the requirement (owner 2026-12-04, "Pack rows"): F-164-T28's one row per dependency depth left
// holes when a filter kept few steps per level; cards now fill every row in queue order, and the dependency lines
// still show what waits on what.
test('F-160-T02, F-164-T53: layoutSituationTree packs every node once in queue order, draws every edge and the flow', () => {
  const order = ['beta:F-002-T01', 'alpha:F-001-T01', 'alpha:F-001-T02'];
  const laid = layoutSituationTree(SAMPLE_GRAPH.nodes, SAMPLE_GRAPH.edges, order, 4);
  // The chain alpha T01 -> T02 -> beta no longer pushes cards down: one row, in queue order, rank by rank.
  assert.deepEqual(
    laid.nodes.map((p) => [p.node.id, p.rank]),
    [
      ['beta:F-002-T01', 1],
      ['alpha:F-001-T01', 2],
      ['alpha:F-001-T02', 3],
    ],
  );
  assert.equal(new Set(laid.nodes.map((p) => p.y)).size, 1);
  assert.ok(laid.nodes[0]!.x < laid.nodes[1]!.x && laid.nodes[1]!.x < laid.nodes[2]!.x);
  assert.equal(laid.edges.filter((e) => e.kind === 'dependency').length, 2);
  assert.equal(laid.edges.filter((e) => e.kind === 'flow').length, 2);
  // Nodes the order does not name still show; a cycle never hangs the layout.
  assert.equal(layoutSituationTree(SAMPLE_GRAPH.nodes, SAMPLE_GRAPH.edges, [], 1).nodes.length, 3);
  const cyclic = [
    { from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false },
    { from: 'alpha:F-001-T02', to: 'alpha:F-001-T01', crossRepo: false },
  ];
  assert.equal(layoutSituationTree(SAMPLE_GRAPH.nodes, cyclic, order, 2).nodes.length, 3);
  // A full row wraps to the next: two columns hold ranks 1 and 2, the third starts the second row on the left.
  const two = layoutSituationTree(SAMPLE_GRAPH.nodes, SAMPLE_GRAPH.edges, order, 2);
  assert.deepEqual(
    two.nodes.map((p) => p.node.id),
    order,
  );
  assert.equal(two.nodes[0]!.y, two.nodes[1]!.y);
  assert.ok(two.nodes[2]!.y > two.nodes[0]!.y);
  assert.equal(two.nodes[2]!.x, two.nodes[0]!.x);
});

// B-189: the whole-solution answer (~1.6 MB, 841 nodes) is far past the old ~31 KB structured cap, so the tools
// process dropped it and the Workshop read "work_graph sent no structured answer". Across the real join (CLI read
// grant -> tools process -> GET /api/live-index/graph) the oversized structured answer must arrive whole, cross-repo
// edges included, so the Workshop renders the graph instead of erroring.
test('B-189: a ~1.6 MB whole-solution work_graph answer rides one tools reply and the Workshop reads it', async () => {
  const big = makeBigGraph();
  const bigBytes = Buffer.byteLength(JSON.stringify(big));
  assert.ok(bigBytes > 1_500_000, `the fixture is whole-solution scale (${bigBytes} bytes)`);
  assert.equal(big.nodes.length, BIG_NODE_COUNT);
  const home = mkdtempSync(join(tmpdir(), 'nerv-wg-big-'));
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const body = (req: IncomingMessage) =>
    new Promise<string>((done) => {
      let raw = '';
      req.on('data', (d) => (raw += d)).on('end', () => done(raw));
    });
  const idx: Server = createServer((req, res) => {
    void (async () => {
      if (req.url !== '/mcp' || req.method !== 'POST') {
        res.statusCode = 404;
        return res.end();
      }
      const m = JSON.parse(await body(req)) as {
        id?: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (m.id === undefined) {
        res.statusCode = 202;
        return res.end();
      }
      const json = (result: unknown) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
      };
      if (m.method === 'initialize')
        return json({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'index' } });
      if (m.method === 'tools/list') return json({ tools: TOOLS });
      calls.push({ name: m.params!.name!, args: m.params!.arguments ?? {} });
      // The coordinator sends the answer as text and as structuredContent; the card reads the structured one whole.
      json({ content: [{ type: 'text', text: JSON.stringify(big) }], structuredContent: big });
    })();
  });
  await new Promise<void>((done) => idx.listen(0, '127.0.0.1', done));
  const idxUrl = `http://127.0.0.1:${(idx.address() as { port: number }).port}/mcp`;
  let r: Runtime | undefined;
  let server: Server | undefined;
  try {
    assert.equal((await runCli(home, 'init')).status, 0);
    r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    await r.ready();
    const tok = 't'.repeat(32);
    server = makeServer(r, tok);
    await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
    const { port } = server.address() as { port: number };
    assert.equal((await runCli(home, 'tools', 'add', 'coordinator', idxUrl)).status, 0);
    assert.equal((await runCli(home, 'tools', 'grant', 'coordinator/work_graph')).status, 0);

    const res = await fetch(`http://127.0.0.1:${port}/api/live-index/graph`, {
      headers: { authorization: 'Bearer ' + tok },
    });
    assert.equal(res.status, 200);
    const view = (await res.json()) as LiveIndexGraphView;
    assert.equal(view.state, 'ready', JSON.stringify(view).slice(0, 300));
    if (view.state !== 'ready') return;
    assert.equal(view.graph.nodes.length, BIG_NODE_COUNT, 'every node arrives, none dropped');
    assert.equal(view.graph.edges.length, big.edges.length, 'every edge arrives');
    assert.equal(
      view.graph.edges.filter((e) => e.crossRepo).length,
      big.edges.filter((e) => e.crossRepo).length,
      'cross-repo edges survive (a per-repo fan-out would drop them)',
    );
    assert.ok(
      calls.some((c) => c.name === 'work_graph'),
      'the tools process called work_graph',
    );
  } finally {
    if (server) {
      server.close();
      server.closeAllConnections();
    }
    await r?.close();
    await new Promise<void>((done) => {
      idx.close(() => done());
      idx.closeAllConnections();
    });
    rmSync(home, { recursive: true, force: true });
  }
});

// F-035 (coordinator): the index serves each node's area and its place in the solution area order; an older index
// sends neither, read as misc and no rank.
test('the work graph answer carries area and area rank, misc and null from an older index', () => {
  const base = { id: 'alpha:F-001-T01', repo: 'alpha', title: 'Invented', state: 'available' };
  const a = readWorkGraphAnswer({
    version: 1,
    nodes: [
      { ...base, area: 'core', areaRank: 3 },
      { ...base, id: 'alpha:F-001-T02' },
    ],
  });
  assert.deepEqual(
    a.nodes.map((n) => [n.area, n.areaRank]),
    [
      ['core', 3],
      ['misc', null],
    ],
  );
});

// F-164-T67 (deliberate, owner 2026-12-05): narrower cards, so each canvas holds more of them than before.
test('F-164-T17: the graph fits as many cards per row as the canvas holds at its zoom, at least one', () => {
  assert.equal(columnsFor(1400, 1), 5);
  assert.equal(columnsFor(1100, 1), 4, 'four cards where three fitted');
  assert.equal(columnsFor(1400, 0.8), 7, 'at 80% the same canvas holds more cards');
  assert.equal(columnsFor(1400, 1.5), 3);
  assert.equal(columnsFor(300, 1), 1);
  assert.equal(columnsFor(0, 1), 1);
});

// F-164-T60: a line that joins two shown steps through hidden ones (bridgeHidden) reaches the drawn line marked
// bridged, in the Graph, Kanban and List layouts, so the canvas draws it dashed.
test('F-164-T60: a bridged line stays marked bridged in every layout', () => {
  const order = ['beta:F-002-T01', 'alpha:F-001-T01', 'alpha:F-001-T02'];
  const edges = [
    { from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false },
    { from: 'beta:F-002-T01', to: 'alpha:F-001-T02', crossRepo: true, bridged: true },
  ];
  for (const laid of [
    layoutSituationTree(SAMPLE_GRAPH.nodes, edges, order, 4),
    layoutMatrix(SAMPLE_GRAPH.nodes, edges, order, 'area', 'kanban', new Set()),
    layoutList(SAMPLE_GRAPH.nodes, edges, order, 600),
  ])
    assert.deepEqual(
      laid.edges.filter((e) => e.kind === 'dependency').map((e) => [e.from, e.to, e.bridged ?? false]),
      [
        ['alpha:F-001-T01', 'alpha:F-001-T02', false],
        ['beta:F-002-T01', 'alpha:F-001-T02', true],
      ],
    );
});
