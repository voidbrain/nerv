// F-214-T02: a fake coordinator live index that serves work_graph in parts (🚦 Coordinator:B-030-T02): `part` open or
// done, pages of at most 1000 nodes by id with `nextCursor`, the edges into a page's nodes with `met` and the met
// prerequisite's `title`, records on the first open page only. `old: true` is an index from before parts: it refuses
// the argument as the coordinator does ("unknown argument part"). Neutral invented data: 1200 open and 300 done steps.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const PAGE = 1000;
const pad = (n: number, w: number) => String(n).padStart(w, '0');

export const OPEN_COUNT = 1200;
export const DONE_COUNT = 300;

/** The whole answer an index without parts sends: 750 steps in each of two projects, every fifth one done. */
export function partedGraph(today: string) {
  const nodes: Record<string, unknown>[] = [];
  const edges: { from: string; to: string; crossRepo: boolean }[] = [];
  const records: Record<string, unknown>[] = [];
  for (const repo of ['alpha', 'beta']) {
    for (let k = 0; k < 750; k++) {
      const record = `F-${pad(Math.floor(k / 10) + 1, 3)}`;
      const step = k % 10;
      const id = `${repo}:${record}-T${pad(step + 1, 2)}`;
      const prev = step ? `${repo}:${record}-T${pad(step, 2)}` : null;
      const done = k % 5 === 0;
      nodes.push({
        id,
        repo,
        stepId: id.split(':')[1],
        parent: record,
        kind: 'step',
        title: `Invented step ${id}`,
        lane: 'agent',
        areas: ['core'],
        area: 'core',
        status: done ? 'closed' : 'planned',
        state: done ? 'done' : prev ? 'locked' : 'available',
        remainingHours: done ? 0 : 1,
        agentHours: 1,
        closedOn: done ? today : null,
        placement: done ? null : nodes.length + 1,
        dependsOn: prev ? [prev] : [],
        unlocks: step < 9 ? [`${repo}:${record}-T${pad(step + 2, 2)}`] : [],
        source: { repo, file: `docs/work/tasks/${id.split(':')[1]}.json`, commit: 'abc1234', url: null },
      });
      if (prev) edges.push({ from: prev, to: id, crossRepo: false });
      if (step === 0)
        records.push({
          id: `${repo}:${record}`,
          repo,
          recordId: record,
          title: `Invented record ${record}`,
          priority: 'P2',
          status: 'open',
          steps: 10,
          stepsDone: 2,
        });
    }
  }
  nodes.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return {
    version: 1,
    snapshot: '2026-12-14T06:00:00.000Z',
    updated: [{ repo: 'alpha', at: '2026-12-14T06:00:00.000Z', error: null }],
    unknown: [],
    nodes,
    edges,
    criticalPath: [],
    totalHours: OPEN_COUNT,
    partial: false,
    gaps: { recordsWithoutSteps: [], missingEstimate: [], danglingPrerequisites: [], brokenChains: [] },
    problems: [],
    facets: { repos: ['alpha', 'beta'], lanes: ['agent'], areas: ['core'] },
    sourceProblems: [],
    repos: [
      { id: 'alpha', emoji: '🚦', label: 'Alpha' },
      { id: 'beta', emoji: '🧪', label: 'Beta' },
    ],
    records,
  };
}

type Whole = ReturnType<typeof partedGraph>;

/** One page of a part, as 🚦 Coordinator:B-030-T02 answers it. */
export function pageOf(whole: Whole, part: 'open' | 'done', cursor?: string) {
  const byId = new Map(whole.nodes.map((n) => [n.id as string, n]));
  const all = whole.nodes
    .filter((n) => (n.state === 'done') === (part === 'done'))
    .sort((a, b) => ((a.id as string) < (b.id as string) ? -1 : 1));
  const rest = cursor ? all.filter((n) => (n.id as string) > cursor) : all;
  const nodes = rest.slice(0, PAGE);
  const mine = new Set(nodes.map((n) => n.id));
  const edges =
    part === 'done'
      ? []
      : whole.edges
          .filter((e) => mine.has(e.to))
          .map((e) => {
            const met = byId.get(e.from)?.state === 'done';
            return met ? { ...e, met, title: byId.get(e.from)!.title } : { ...e, met };
          });
  const { records, ...rest_ } = whole;
  const page = {
    ...rest_,
    part,
    total: all.length,
    nodes,
    edges,
    nextCursor: rest.length > PAGE ? (nodes.at(-1)!.id as string) : null,
  };
  return part === 'open' && !cursor ? { ...page, records } : page;
}

export const WORK_GRAPH_TOOL = {
  name: 'work_graph',
  description: 'The dependency graph, in parts.',
  inputSchema: { type: 'object' },
  annotations: { readOnlyHint: true, destructiveHint: false },
};

export interface PartsIndex {
  server: Server;
  url: string;
  /** The work_graph arguments in the order the index received them. */
  calls: Record<string, unknown>[];
  /** Holds every done page until the returned function is called. */
  holdDone(): () => void;
  /** The next page read gets a new `updated`, as a rebuild between pages would give it. */
  rebuildBeforeNextPage(): void;
  /** The next done page read gets a new `updated`: a rebuild between the open and the done part. */
  rebuildBeforeDone(): void;
}

export function partsIndex(
  opts: { today: string; graph?: Whole; old?: boolean; extraTools?: Record<string, unknown>[]; answers?: Record<string, unknown> },
  ): Promise<PartsIndex> {
  let whole = opts.graph ?? partedGraph(opts.today);
  const calls: Record<string, unknown>[] = [];
  let gate: Promise<void> = Promise.resolve();
  let rebuild = false;
  let rebuildDone = false;
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', async () => {
      const m = JSON.parse(raw);
      if (m.id === undefined) return res.writeHead(202).end();
      const json = (result: unknown) =>
        res.setHeader('content-type', 'application/json').end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
      if (m.method === 'initialize') return json({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
      if (m.method === 'tools/list') return json({ tools: [WORK_GRAPH_TOOL, ...(opts.extraTools ?? [])] });
      if (m.params.name !== 'work_graph') {
        const a = opts.answers?.[m.params.name] ?? { version: 1, snapshot: whole.snapshot, unknown: [] };
        return json({ content: [{ type: 'text', text: JSON.stringify(a) }], structuredContent: a });
      }
      const args = (m.params.arguments ?? {}) as Record<string, unknown>;
      calls.push(args);
      if (opts.old && Object.keys(args).some((k) => k === 'part' || k === 'cursor'))
        return json({ content: [{ type: 'text', text: `unknown argument ${'part' in args ? 'part' : 'cursor'}` }], isError: true });
      if (rebuild && args.cursor) {
        rebuild = false;
        whole = { ...whole, updated: [{ repo: 'alpha', at: '2026-12-14T06:05:00.000Z', error: null }] };
      }
      if (rebuildDone && args.part === 'done') {
        rebuildDone = false;
        whole = { ...whole, updated: [{ repo: 'alpha', at: '2026-12-14T06:10:00.000Z', error: null }] };
      }
      if (args.part === 'done') await gate;
      const a =
        args.part === 'open' || args.part === 'done'
          ? pageOf(whole, args.part, args.cursor as string | undefined)
          : whole;
      json({ content: [{ type: 'text', text: '(structured)' }], structuredContent: a });
    });
  });
  return new Promise((done) =>
    server.listen(0, '127.0.0.1', () =>
      done({
        server,
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
        calls,
        holdDone() {
          let release!: () => void;
          gate = new Promise((r) => (release = r));
          return release;
        },
        rebuildBeforeNextPage() {
          rebuild = true;
        },
        rebuildBeforeDone() {
          rebuildDone = true;
        },
      }),
    ),
  );
}
