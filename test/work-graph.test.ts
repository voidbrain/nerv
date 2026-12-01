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
import { readWorkGraphAnswer, type LiveIndexGraphView } from '../src/live-index.ts';
import { readLiveIndexGraph } from '../src/runtime-tools.ts';
import { ProcessClient } from '../src/process-client.ts';
import { Store } from '../src/store.ts';
import { layoutWorkGraph } from '../web/src/work-graph-layout.ts';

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
  ],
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
  return { url: `http://127.0.0.1:${port}/mcp`, calls, close: () => new Promise<void>((done) => s.close(() => done())) };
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
  const tools = new ProcessClient(new URL('../src/tools-process.ts', import.meta.url), [home], 'tools', 30_000);
  const store = new Store(':memory:');
  const { server } = makeServer(
    {
      ...store,
      list: () => store.list(),
      pendingReminders: () => store.pendingReminders(),
      inboxPage: (a, l, id) => store.inboxPage(a, l, id),
      reminderPage: (b, l) => store.reminderPage(b, l),
      inboxHistory: (b, l) => store.inboxHistory(b, l),
      dashboardHistory: (s) => store.dashboardHistory(s),
      add: (t, d, n, o) => store.add(t, d, n, o),
      update: (i, p) => store.update(i, p),
      cancel: (i) => store.cancel(i),
      liveIndexGraph: (q) => readLiveIndexGraph({ home, toolsProcess: () => tools }, q),
    },
    { token: 'tok', home },
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  const get = async (qs = '') => {
    const r = await fetch(`http://127.0.0.1:${port}/api/live-index/graph${qs}`, {
      headers: { authorization: 'Bearer tok' },
    });
    return { status: r.status, body: (await r.json()) as LiveIndexGraphView | { error: string } };
  };

  try {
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
    assert.equal(rv.graph.nodes[1]!.source.url, 'https://github.com/example/alpha/blob/abc1234/docs/work/tasks/F-001-T02.json');

    const filtered = await get('?repo=alpha');
    assert.equal(filtered.status, 200);
    assert.ok((filtered.body as Extract<LiveIndexGraphView, { state: 'ready' }>).graph.nodes.every((n) => n.repo === 'alpha'));

    // Unknown query param rejected.
    assert.equal((await get('?bogus=1')).status, 400);

    // 4. Index stopped -> offline, never shown as empty work.
    await idx.close();
    const down = await get();
    assert.equal(down.status, 200);
    assert.equal((down.body as LiveIndexGraphView).state, 'offline');
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    tools.stop();
    await idx.close().catch(() => {});
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-160-T02: layoutWorkGraph places nodes deterministically in swimlanes and layers without hanging on cycles', () => {
  const laid = layoutWorkGraph(SAMPLE_GRAPH.nodes, SAMPLE_GRAPH.edges, 'lane');
  assert.equal(laid.lanes.length, 2);
  assert.equal(laid.nodes.length, 3);
  const byId = new Map(laid.nodes.map((n) => [n.node.id, n]));
  assert.ok(byId.get('alpha:F-001-T01')!.x < byId.get('alpha:F-001-T02')!.x);
  assert.ok(byId.get('alpha:F-001-T02')!.x < byId.get('beta:F-002-T01')!.x);
  assert.notEqual(byId.get('alpha:F-001-T02')!.y, byId.get('beta:F-002-T01')!.y);
  assert.equal(laid.edges.length, 2);
  // By repo groups into alpha and beta swimlanes.
  const byRepo = layoutWorkGraph(SAMPLE_GRAPH.nodes, SAMPLE_GRAPH.edges, 'repo');
  assert.deepEqual(
    byRepo.lanes.map((l) => l.id),
    ['alpha', 'beta'],
  );
});
