// F-252-T01: a verify queue. 325 implemented steps were never verified: the freeze's verify-and-close brief (B-445-T02)
// applied only to startable planned steps. A queue run with verify: true freezes only implemented steps whose work
// merged, in Workshop order, each to verify and close; the supervisor's next step starts them. Across the join: queue run
// → readQueueNext (as POST /api/queues/N/next runs it) → QueueStore.next → nextInQueue. Invented data.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { batchBrief } from '../src/batch-brief.ts';
import { databasePath } from '../src/config.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { fingerprint } from '../src/mcp.ts';
import type { ProcessClient } from '../src/process-client.ts';
import { parseQueueRuns, QueueRunError } from '../src/queue-runs.ts';
import { VERIFY_BRIEF } from '../src/queue-store.ts';
import { nextInQueue } from '../src/queues.ts';
import { readQueueNext } from '../src/runtime-tools.ts';
import { ShippedReader } from '../src/shipped-work.ts';
import { Store } from '../src/store.ts';

const T = (n: number) => `alpha:B-001-T0${n}`;
const at = new Date('2030-01-08T10:00:00Z');
const implemented = (n: number, placement: number, extra: Record<string, unknown> = {}) => ({
  id: T(n),
  repo: 'alpha',
  parent: 'B-001',
  title: `Invented ${T(n)}`,
  state: 'available',
  status: 'implemented',
  areas: ['core'],
  remainingHours: 0,
  placement,
  prs: [{ number: 10 + n, state: 'merged', ci: 'success' }],
  ...extra,
});
const GRAPH = {
  version: 1,
  snapshot: '2030-01-08T09:00:00.000Z',
  nodes: [
    implemented(1, 3),
    implemented(2, 1),
    // Implemented, its PR not merged and no merged PR names it: not verified yet.
    implemented(3, 2, { prs: [{ number: 13, state: 'closed', ci: null }] }),
    // Planned and startable: a verify queue leaves it to the other queues.
    { ...implemented(4, 4), status: 'planned', remainingHours: 1, prs: [] },
    // Only the owner can check it.
    implemented(5, 5, { category: 'owner-check' }),
    // An open PR names it.
    implemented(6, 6, { prs: [{ number: 16, state: 'open', ci: null }] }),
    // Taken by Q-02's open batch.
    implemented(7, 7),
  ],
  edges: [],
  repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
};
const WORK_GRAPH = {
  name: 'work_graph',
  description: 'Invented work_graph.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  annotations: { readOnlyHint: true, destructiveHint: false },
};
const toolsProcess = () => ({ call: async () => ({ structured: GRAPH }) }) as unknown as ProcessClient;
const quiet = () => new ShippedReader(async () => '[]');

describe('F-252-T01 a verify queue run', () => {
  const run = { runner: 'claude', model: 'default', start: 'now' };

  it('takes verify: true, and refuses any other value or named steps beside it', () => {
    assert.deepEqual(parseQueueRuns([{ ...run, verify: true }]), [{ ...run, verify: true }]);
    for (const bad of [
      { ...run, verify: false },
      { ...run, verify: 'yes' },
      { ...run, verify: 1 },
      { ...run, verify: true, steps: ['B-001-T01'] },
    ])
      assert.throws(
        () => parseQueueRuns([bad]),
        (e: unknown) =>
          e instanceof QueueRunError && e.problem === 'shape' && /verify is true or left out/.test(e.message),
      );
  });

  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  function world(): { home: string; store: Store } {
    const home = mkdtempSync(join(tmpdir(), 'nerv-verify-run-'));
    roots.push(home);
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        tools: {
          mcp: [{ id: 'coordinator', url: 'http://127.0.0.1:9/mcp' }],
          grants: [
            {
              server: 'coordinator',
              tool: 'work_graph',
              effect: 'read',
              eva: '00',
              fingerprint: fingerprint(WORK_GRAPH),
            },
          ],
        },
      }),
    );
    const store = new Store(databasePath(home), undefined, { home });
    store.queues().freeze(2, [T(7)], at);
    return { home, store };
  }

  it('freezes only implemented steps whose work merged, in Workshop order, each with the verify brief', async () => {
    const { home, store } = world();
    try {
      const r = await readQueueNext({ home, toolsProcess, shipped: quiet() }, store.queues(), 5, [], true);
      assert.equal(r.frozen, true, r.note);
      assert.deepEqual(
        r.batch!.steps.map((s) => s.step),
        [T(2), T(1)],
      );
      for (const s of r.batch!.steps) {
        assert.ok(s.brief!.startsWith(`${VERIFY_BRIEF} PR #1`), s.brief);
        assert.match(s.brief!, /records-only PR/);
      }
    } finally {
      store.close();
    }
  });

  it('F-185-T55: of three built steps the one that holds two others is taken first, then the one that holds one', async () => {
    const { home, store } = world();
    const waiter = (n: number, dependsOn: string[]) => ({
      ...implemented(n, 10 + n),
      status: 'planned',
      remainingHours: 1,
      prs: [],
      dependsOn,
    });
    // Workshop order alone would give T02, T01, T03; the waits put T03 (two) first, then T01 (one), then T02 (none).
    const graph = {
      ...GRAPH,
      nodes: [implemented(1, 2), implemented(2, 1), implemented(3, 3), waiter(4, [T(3)]), waiter(5, [T(3), T(1)])],
    };
    const process = () => ({ call: async () => ({ structured: graph }) }) as unknown as ProcessClient;
    try {
      const r = await readQueueNext({ home, toolsProcess: process, shipped: quiet() }, store.queues(), 5, [], true);
      assert.equal(r.frozen, true, r.note);
      assert.deepEqual(
        r.batch!.steps.map((s) => s.step),
        [T(3), T(1), T(2)],
      );
    } finally {
      store.close();
    }
  });

  it('F-256-T78: a built step that waits for an answer of the owner is left out of the batch', async () => {
    const { home, store } = world();
    const graph = {
      ...GRAPH,
      nodes: [
        ...GRAPH.nodes,
        implemented(8, 0, { block: { kind: 'owner', id: 'alpha:B-001-T09' } }),
        implemented(9, 8, { block: { kind: 'unknown', id: 'alpha:B-001-T10' } }),
      ],
    };
    const process = () => ({ call: async () => ({ structured: graph }) }) as unknown as ProcessClient;
    try {
      const r = await readQueueNext({ home, toolsProcess: process, shipped: quiet() }, store.queues(), 5, [], true);
      const steps = r.batch!.steps.map((s) => s.step);
      assert.ok(!steps.includes(T(8)), 'the step that waits for the owner is not given to a queue');
      assert.deepEqual(steps, [T(2), T(1), T(9)]);
    } finally {
      store.close();
    }
  });

  it('a step a verify queue froze once is not frozen to verify again; with none left nothing freezes', async () => {
    const { home, store } = world();
    const q = store.queues();
    try {
      await readQueueNext({ home, toolsProcess, shipped: quiet() }, q, 5, [], true);
      for (const s of [T(2), T(1)]) q.progress(5, s, { state: 'skipped', note: 'invented: needs a look' });
      q.sweep(5, 'skipped', 'invented');
      q.report(5, '## Landed\nNone.\n## Failed\nNone.\n## Waiting on the owner\nNone.\n## Next batch\nNone.\n');
      const r = await readQueueNext({ home, toolsProcess, shipped: quiet() }, q, 5, [], true);
      assert.equal(r.frozen, false);
      assert.match(r.note, /no implemented step with merged work is left to verify/);
    } finally {
      store.close();
    }
  });

  it('the supervisor starts a verify step awaiting verification; without its brief it stays held', async () => {
    const { home, store } = world();
    try {
      const r = await readQueueNext({ home, toolsProcess, shipped: quiet() }, store.queues(), 5, [], true);
      const graph = readWorkGraphAnswer(GRAPH);
      const batches = new Map([[5, r.batch!.steps.map((s) => s.step)]]);
      const verify = new Set(r.batch!.steps.map((s) => s.step));
      assert.equal(nextInQueue(5, graph.nodes, { batches, verify }).step, T(2));
      assert.equal(nextInQueue(5, graph.nodes, { batches }).step, null);
    } finally {
      store.close();
    }
  });
});

describe('F-252-T01 review of #2170: the batch brief on owner checks', () => {
  const steps = (brief?: string) => [
    { step: T(1), state: 'open' as const, pr: null, note: null, updated: null, brief },
  ];
  it('a batch with a verify step says an owner check leaves the step implemented, named, never closed or reopened', () => {
    const text = batchBrief({ queue: 5, batch: 1, steps: steps(`${VERIFY_BRIEF} PR #11 merged; confirm it`) });
    assert.match(
      text,
      /needs a look, the phone, a device or the owner leaves the step implemented; name that item .* never close or reopen the step for it/,
    );
  });
  it('a batch with no verify step is told nothing new', () => {
    assert.doesNotMatch(batchBrief({ queue: 5, batch: 1, steps: steps() }), /verify and close/);
  });
});
