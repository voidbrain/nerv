// F-240-T03: every queue closes built steps by itself, whoever built them: a few after each batch of its own work, those
// other work waits on first, and a whole batch of them when nothing else can start. Before, an implemented step waited
// for a verify queue no page could switch on, and queues stood idle beside hundreds of them. Across the join: readQueueNext
// (as the supervisor runs it) → QueueStore.next. Invented data.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { databasePath } from '../src/config.ts';
import { fingerprint } from '../src/mcp.ts';
import type { ProcessClient } from '../src/process-client.ts';
import { VERIFY_BRIEF, type QueueStore } from '../src/queue-store.ts';
import { readQueueNext } from '../src/runtime-tools.ts';
import { ShippedReader } from '../src/shipped-work.ts';
import { Store } from '../src/store.ts';

const T = (n: number) => `alpha:B-001-T${String(n).padStart(2, '0')}`;
const at = new Date('2030-01-08T10:00:00Z');
const step = (n: number, extra: Record<string, unknown> = {}) => ({
  id: T(n),
  repo: 'alpha',
  parent: 'B-001',
  title: `Invented ${T(n)}`,
  state: 'available',
  status: 'planned',
  areas: ['core'],
  remainingHours: 1,
  placement: n,
  prs: [],
  ...extra,
});
const built = (n: number, extra: Record<string, unknown> = {}) =>
  step(n, {
    status: 'implemented',
    remainingHours: 0,
    prs: [{ number: 100 + n, state: 'merged', ci: 'success' }],
    ...extra,
  });
const WORK_GRAPH = {
  name: 'work_graph',
  description: 'Invented work_graph.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  annotations: { readOnlyHint: true, destructiveHint: false },
};

describe('F-240-T03 a queue closes built steps', () => {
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
    return { home, store };
  }

  /** The queue's next batch, from a graph of `nodes`: its steps, and whether they are closing checks. */
  const next = async (
    home: string,
    q: QueueStore,
    nodes: object[],
    limit: number | null = null,
    named: string[] = [],
  ) => {
    const graph = {
      version: 1,
      snapshot: '2030-01-08T09:00:00.000Z',
      nodes,
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    };
    const toolsProcess = () => ({ call: async () => ({ structured: graph }) }) as unknown as ProcessClient;
    const r = await readQueueNext(
      { home, toolsProcess, shipped: new ShippedReader(async () => '[]') },
      q,
      1,
      named,
      false,
      () => limit,
    );
    const steps = r.frozen ? r.batch!.steps : [];
    return { ids: steps.map((s) => s.step), closing: steps.map((s) => s.brief?.startsWith(VERIFY_BRIEF) ?? false), r };
  };
  /** Ends the queue's batch, each step done. */
  const end = (q: QueueStore) => {
    for (const s of q.current(1)!.steps) q.progress(1, s.step, { state: 'done' });
    q.sweep(1, 'skipped', 'invented');
    q.report(1, '## Landed\nNone.\n## Failed\nNone.\n## Waiting on the owner\nNone.\n## Next batch\nNone.\n');
  };

  it('after a batch of its own work it closes three at most, those that others wait on first; then its own work again', async () => {
    const { home, store } = world();
    const q = store.queues();
    try {
      q.freeze(1, [T(90)], at);
      end(q);
      const nodes = [
        ...[1, 2, 3, 4, 5].map((n) => built(n)),
        step(20, { state: 'locked', dependsOn: [T(5)] }),
        step(21, { state: 'locked', dependsOn: [T(5), T(4)] }),
        step(30),
      ];
      const first = await next(home, q, nodes);
      assert.deepEqual(first.ids, [T(5), T(4), T(1)], first.r.note);
      assert.deepEqual(first.closing, [true, true, true]);
      end(q);
      const second = await next(home, q, nodes);
      assert.deepEqual(second.ids, [T(30)], second.r.note);
    } finally {
      store.close();
    }
  });

  it('with nothing else to start it closes a whole batch, and is not said to be stuck', async () => {
    const { home, store } = world();
    const q = store.queues();
    try {
      const nodes = Array.from({ length: 12 }, (_, i) => built(i + 1));
      const r = await next(home, q, nodes);
      assert.equal(r.ids.length, 10, r.r.note);
      assert.ok(r.closing.every(Boolean));
      assert.deepEqual(q.keptStuck(1), []);
      end(q);
      assert.deepEqual((await next(home, q, nodes)).ids, [T(11), T(12)], 'after a closing batch too, never one twice');
    } finally {
      store.close();
    }
  });

  it('starts with its own work, does what the owner named first, and keeps to the jobs it has left', async () => {
    const { home, store } = world();
    const q = store.queues();
    try {
      const nodes = [...[1, 2, 3].map((n) => built(n)), step(30), step(31)];
      assert.deepEqual((await next(home, q, nodes, 1)).ids, [T(30)], 'its first batch is work');
      end(q);
      assert.deepEqual(
        (await next(home, q, nodes, null, ['B-001-T31'])).ids,
        [T(31)],
        'a named step is not made to wait',
      );
      end(q);
      assert.deepEqual((await next(home, q, nodes, 2)).ids, [T(1), T(2)]);
      end(q);
      const none = await next(home, q, nodes, 0);
      assert.deepEqual([none.ids, none.r.frozen], [[], false]);
    } finally {
      store.close();
    }
  });

  it('with nothing to do and nothing to close it freezes nothing, and says why the work cannot start', async () => {
    const { home, store } = world();
    try {
      const r = await next(home, store.queues(), [step(1, { state: 'locked', dependsOn: [T(2)] })]);
      assert.equal(r.r.frozen, false);
      assert.match(r.r.note, /no step can start now/);
    } finally {
      store.close();
    }
  });
});
