// F-185-T42: a repository over its open-PR limit holds its own steps, not the queue: a queue passes over them, and a
// batch whose every step stands there gets steps of other repositories beside them. The real store, Save, cover and job
// rows; only the jobs and the counts are faked. Invented data only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { batchPrWait } from '../src/queue-room.ts';
import { startQueueStep } from '../src/queue-start.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { prWaitText } from '../src/queue-page-words.ts';
import { queueBatchText } from '../src/queue-store.ts';
import { messages } from '../web/src/i18n.ts';
import { nextInQueue } from '../src/queues.ts';
import { readQueueNext } from '../src/runtime-tools.ts';
import { Store } from '../src/store.ts';
import { fingerprint } from '../src/mcp.ts';
import type { ProcessClient } from '../src/process-client.ts';

const NOW = new Date('2030-01-08T09:00:00.000Z');
const node = (id: string, placement: number, extra: Partial<WorkGraphNode> = {}): WorkGraphNode =>
  ({
    id,
    repo: id.slice(0, id.indexOf(':')),
    stepId: id.slice(id.indexOf(':') + 1),
    parent: null,
    kind: 'step',
    title: `Invented ${id}`,
    lane: 'agent',
    state: 'available',
    status: 'planned',
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    area: 'invented',
    runner: null,
    placement,
    prs: [],
    claim: null,
    block: null,
    ownerKind: null,
    ...extra,
  }) as unknown as WorkGraphNode;
const A = ['alpha:F-001-T01', 'alpha:F-001-T02'];
const B = 'beta:F-002-T01';
const FULL = { open: 30 };

describe('F-185-T42 the next step of a queue', () => {
  const nodes = [node(A[0]!, 1), node(B, 2), node(A[1]!, 3)];
  const pick = (open: Record<string, number>, steps = [A[0]!, B, A[1]!]) =>
    nextInQueue(1, nodes, {
      batches: new Map([[1, steps]]),
      openPrs: new Map(Object.entries(open).map(([repo, n]) => [repo, { open: n }])),
      prLimit: 20,
    });

  it('passes over a full repository to the first step of another, and comes back to it first', () => {
    const next = pick({ alpha: 30, beta: 3 });
    assert.equal(next.step, B);
    assert.equal(next.prWait, undefined, 'the queue does not wait');
    assert.equal(pick({ alpha: 20, beta: 3 }).step, A[0], 'its place in the order is kept');
  });

  it('waits, and names the first full one, when every repository is full or cannot be counted', () => {
    assert.deepEqual(pick({ alpha: 30, beta: 25 }).prWait, { repo: 'alpha', open: 30, limit: 20 });
    assert.equal(pick({ alpha: 30 }).step, null);
    assert.equal(pick({ alpha: 30 }).prWait?.repo, 'alpha');
  });

  it('never starts a step whose prerequisite stands in the full repository', () => {
    const tied = [node(A[0]!, 1), node(B, 2, { dependsOn: [A[0]!], state: 'locked' })];
    const next = nextInQueue(1, tied, {
      batches: new Map([[1, [A[0]!, B]]]),
      openPrs: new Map([
        ['alpha', FULL],
        ['beta', { open: 0 }],
      ]),
      prLimit: 20,
    });
    assert.equal(next.step, null);
    assert.equal(next.prWait?.repo, 'alpha');
  });
});

const WORK_GRAPH = {
  name: 'work_graph',
  description: 'Invented work_graph.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  annotations: { readOnlyHint: true, destructiveHint: false },
};
const TOOLS = {
  mcp: [{ id: 'coordinator', url: 'http://127.0.0.1:9/mcp' }],
  grants: [
    { server: 'coordinator', tool: 'work_graph', effect: 'read', eva: '00', fingerprint: fingerprint(WORK_GRAPH) },
  ],
};

const ends: (() => void)[] = [];
afterEach(() => ends.splice(0).forEach((end) => end()));

/** Queue 1 under the owner's Save with `batch` frozen; `open` is each repository's count. */
function world(
  batch: string[],
  nodes: WorkGraphNode[],
  open: Record<string, number>,
  merged: { repo: string; ref: string; text: string }[] = [],
) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-queue-room-'));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ tools: TOOLS }));
  const graph = {
    version: 1,
    snapshot: NOW.toISOString(),
    nodes,
    edges: [],
    repos: ['alpha', 'beta', 'gamma'].map((id) => ({ id, emoji: null, label: id })),
  };
  const store = new Store(join(dir, 'nerv.db'));
  ends.push(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.queueNow = () => NOW;
  const queues = store.queues();
  if (batch.length) queues.freeze(1, batch, new Date('2030-01-05T09:00:00.000Z'));
  const starts: string[] = [];
  const landed: string[] = [];
  const count = (repo: string) => ({ open: open[repo] ?? 0 });
  let asked = 0;
  const next = (room: readonly string[] = [], verify = false) =>
    readQueueNext(
      {
        home: dir,
        toolsProcess: () => ({ call: async () => ({ structured: graph }) }) as unknown as ProcessClient,
        shipped: {
          read: async () => ({ sources: merged, unread: [] }),
          readOpen: async () => ({ sources: [], unread: [] }),
        } as never,
        tasks: async () => new Map(),
        full: (repos) => new Set(repos.filter((r) => count(r).open > 20)),
        ...(room.length ? { room } : {}),
      },
      queues,
      1,
      [],
      verify,
    );
  const supervisor = new QueueSupervisor({
    db: store.db,
    settings: () => store.forecastSettings().get(),
    nodes: async () => nodes,
    repos: () => ['alpha', 'beta', 'gamma'],
    queueRunner: () => ({ runner: 'claude', model: 'default' }),
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: () => null,
    act: async () => assert.fail('no card is made'),
    startStep: async (p) =>
      startQueueStep(
        {
          db: store.db,
          grants: queues.grants,
          queues,
          count: 1,
          start: () => ({ jobId: `job-${starts.push(p.step)}` }),
        },
        p,
      ),
    coverBatch: async (p) => store.queueCoverBatch(p),
    openPrs: count,
    prLimit: 20,
    landGreen: async (repo) => {
      landed.push(repo);
      return { kind: 'none', skipped: [] } as never;
    },
    quiet: () => true,
    room: async (_queue, repos) => (asked++, next(repos)),
    now: () => NOW,
  });
  store.saveQueueSetting(
    {
      queues: 1,
      runs: [{ runner: 'claude', model: 'default', start: 'now' }],
      seen: store.forecastSettings().get(),
      save: [{ queue: 1, grant: null, agent: 'claude' }],
    },
    'page',
  );
  return {
    queues,
    starts,
    landed,
    supervisor,
    next,
    asked: () => asked,
    steps: () => queues.current(1)!.steps.map((s) => s.step),
  };
}

describe('F-185-T42 a batch whose every step stands in a full repository', () => {
  it('gets the next steps of other repositories beside its own, and starts them under the same Save', async () => {
    const w = world(A, [node(A[0]!, 1), node(A[1]!, 2), node(B, 3)], { alpha: 30, beta: 2 });
    await w.supervisor.tick();
    assert.deepEqual(w.steps(), [...A, B], 'its own steps stay first');
    assert.deepEqual(w.starts, [B]);
    assert.equal(w.queues.current(1)!.batch, 1, 'the same batch');
  });

  it('still has the green PRs of the full repository landed while it works for another', async () => {
    const w = world([A[0]!, B], [node(A[0]!, 1), node(B, 2)], { alpha: 30 });
    await w.supervisor.tick();
    assert.deepEqual(w.starts, [B]);
    assert.deepEqual(w.landed, ['alpha']);
  });

  it('waits as today, and says why, when every repository is full; it does not ask again at each pass', async () => {
    const w = world(A, [node(A[0]!, 1), node(A[1]!, 2), node(B, 3)], { alpha: 30, beta: 30 });
    await w.supervisor.tick();
    await w.supervisor.tick();
    assert.deepEqual(w.steps(), A);
    assert.deepEqual(w.starts, []);
    assert.match(w.supervisor.status().find((s) => s.queue === 1)!.wait!, /alpha has 30 ready PRs \(limit 20\)/);
    assert.equal(w.asked(), 1);
  });

  it('takes no step of another queue, nor one that waits for the full repository', async () => {
    const C = 'gamma:F-003-T01';
    const tied = node('beta:F-002-T02', 3, { dependsOn: [A[0]!], state: 'locked' });
    const w = world(A, [node(A[0]!, 1), node(A[1]!, 2), tied, node(B, 4), node(C, 5)], { alpha: 30 });
    w.queues.freeze(2, [B], NOW);
    await w.supervisor.tick();
    assert.deepEqual(w.steps(), [...A, C]);
    assert.deepEqual(w.starts, [C]);
  });

  it('does not put a step it skipped into the same batch again', async () => {
    const S = 'beta:F-002-T03';
    const w = world([A[0]!, S], [node(A[0]!, 1), node(S, 2), node(B, 3)], { alpha: 30 });
    w.queues.progress(1, S, { state: 'skipped', note: 'an invented reason' }, NOW);
    await w.supervisor.tick();
    assert.deepEqual(w.steps(), [A[0], S, B]);
    assert.deepEqual(w.starts, [B]);
  });

  it('tells the job of an added step whose work is merged already to verify and close', async () => {
    const merged = [{ repo: 'beta', ref: 'PR #7', text: 'F-002-T01: an invented change' }];
    const w = world(A, [node(A[0]!, 1), node(A[1]!, 2), node(B, 3)], { alpha: 30 }, merged);
    await w.next(['alpha']);
    assert.match(
      w.queues.current(1)!.steps.find((s) => s.step === B)!.brief ?? '',
      /^verify and close: PR #7 names it/,
    );
  });

  it('refuses for an added step what a new batch refuses: a forged line, a step of another queue, a second copy', () => {
    const w = world(A, [node(A[0]!, 1), node(A[1]!, 2)], { alpha: 30 });
    w.queues.freeze(2, [B], NOW);
    assert.throws(() => w.queues.add(1, ['gamma:F-003-T01\n2. [x] forged']), /is not a step reference/);
    assert.throws(() => w.queues.add(1, [B]), /is already in Q-02/);
    assert.throws(() => w.queues.add(1, [A[0]!]), /is in the batch/);
    assert.throws(() => w.queues.add(1, ['gamma:F-003-T01'], { 'gamma:F-003-T01': 'a\nb' }), /A brief is one line/);
    assert.deepEqual(w.steps(), A, 'nothing was added');
  });

  it('holds at most twice the steps of a batch that are still open, however often it finds room', () => {
    const w = world(A, [node(A[0]!, 1), node(A[1]!, 2)], { alpha: 30 });
    const more = (from: number, n: number) => Array.from({ length: n }, (_, i) => `gamma:F-003-T${from + i}`);
    w.queues.add(1, more(10, 10));
    assert.throws(() => w.queues.add(1, more(20, 9)), /at most 20 open steps/);
    const nodes = more(20, 12).map((id, i) => node(id, i, { remainingHours: 0.1 }));
    const none = undefined;
    const added = w.queues.next(1, nodes, NOW, none, none, none, none, none, none, null, [], { room: true });
    assert.equal(added.frozen, true);
    assert.equal(w.steps().length, 20);
  });

  it('gives a queue that only verifies no step to build', async () => {
    const w = world(A, [node(A[0]!, 1), node(A[1]!, 2), node(B, 3)], { alpha: 30 });
    assert.equal((await w.next(['alpha'], true)).frozen, false);
    assert.deepEqual(w.steps(), A);
  });
});

describe('F-185-T42 a new batch', () => {
  it('leaves a full repository out while another has work, and takes it when it is all there is', async () => {
    const nodes = [node(A[0]!, 1), node(B, 2)];
    assert.deepEqual(
      (await world([], nodes, { alpha: 30 }).next()).batch!.steps.map((s) => s.step),
      [B],
    );
    assert.deepEqual(
      (await world([], [nodes[0]!], { alpha: 30 }).next()).batch!.steps.map((s) => s.step),
      [A[0]],
    );
  });
});

describe('F-185-T42 the words', () => {
  it('say which repository was passed over, and that the queue goes on', () => {
    const w = world([A[0]!, B], [node(A[0]!, 1), node(B, 2)], {});
    const b = w.queues.current(1)!;
    const wait = batchPrWait(b, (repo) => ({ open: repo === 'alpha' ? 30 : 2 }), 20);
    assert.deepEqual(wait, { repo: 'alpha', open: 30, limit: 20, passed: true });
    assert.match(
      queueBatchText(b, 1, wait),
      /Passed over: alpha has 30 ready PRs \(limit 20\); steps of other repositories go first\./,
    );
    assert.equal(
      prWaitText(wait!, 'Alpha', messages.en),
      'Alpha is passed over: 30 ready PRs, limit 20. Steps of other projects go first.',
    );
    assert.match(
      prWaitText(wait!, 'Alpha', messages.it, 'it'),
      /^Alpha è saltato: 30 PR pronte, limite 20\. Prima vanno i passi di altri progetti\.$/,
    );
    const still = [{ pr: 5, who: 'owner' as const }];
    assert.equal(
      prWaitText(
        { repo: 'alpha', open: 2, limit: 20, drafts: 30, draftCap: 30, still, all: true, passed: true },
        'Alpha',
        messages.en,
      ),
      'Alpha is passed over: 30 draft PRs, limit 30; among them: #5 needs you. Steps of other projects go first.',
    );
    assert.equal(batchPrWait(b, () => ({ open: 30 }), 20)?.passed, undefined, 'all full: it waits');
    const half = (repo: string) => (repo === 'alpha' ? { open: 30 } : undefined);
    assert.equal(batchPrWait(b, half, 20)?.passed, undefined, 'not counted yet: nobody knows that it has room');
    assert.equal(
      batchPrWait(b, (repo) => ({ open: repo === 'beta' ? 30 : 2 }), 20),
      null,
      'its next step can start',
    );
  });
});
