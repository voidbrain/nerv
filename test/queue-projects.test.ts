// F-185-T78: a queue set to one or more projects takes every step of them that an agent can start, in the solution's
// order, also those that come later, and none of another project. What it leaves out is counted. Invented data only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { riverPlan } from '../src/batch-river.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { fingerprint } from '../src/mcp.ts';
import type { ProcessClient } from '../src/process-client.ts';
import { freeProjects, projectTakes } from '../src/queue-projects.ts';
import { changeQueueProjects } from '../src/queue-run-change.ts';
import { parseQueueRuns } from '../src/queue-runs.ts';
import { readQueueNext } from '../src/runtime-tools.ts';
import { Store } from '../src/store.ts';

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
const A1 = node('alpha:F-001-T01', 1);
const B1 = node('beta:F-002-T01', 2);
const A2 = node('alpha:F-001-T02', 3);
const C1 = node('gamma:F-003-T01', 4);
const RUN = { runner: 'claude', model: 'default', start: 'now' };

describe('F-185-T78 the setting', () => {
  it('holds one or more projects, and refuses what is no project, a second copy and a queue that only verifies', () => {
    const [run] = parseQueueRuns([{ ...RUN, projects: ['alpha', 'project-harness'] }]);
    assert.deepEqual(run!.projects, ['alpha', 'project-harness']);
    for (const projects of [[], ['alpha', 'alpha'], ['Alpha/../x'], 'alpha', [1]])
      assert.throws(() => parseQueueRuns([{ ...RUN, projects }]), /projects lists/);
    assert.throws(() => parseQueueRuns([{ ...RUN, projects: ['alpha'], verify: true }]), /verify/);
  });

  it('can be changed on a queue that runs, and taken away again', () => {
    const settings = { queues: 1, runs: parseQueueRuns([{ ...RUN, queue: 1, steps: ['F-001-T02'] }]) };
    const set = changeQueueProjects(settings, 1, ['beta'], NOW.getTime());
    assert.deepEqual(set.runs[0], { ...RUN, queue: 1, steps: ['F-001-T02'], projects: ['beta'] });
    assert.deepEqual(changeQueueProjects(set, 1, undefined, NOW.getTime()).runs, settings.runs);
    assert.throws(() => changeQueueProjects(set, 1, [], NOW.getTime()), /projects lists/);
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

/** Queue 1's next freeze, over the real reader and store, from `nodes` the test may change between two of them. */
function queue(nodes: WorkGraphNode[], projects?: string[], named: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-queue-projects-'));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ tools: TOOLS }));
  const store = new Store(join(dir, 'nerv.db'));
  ends.push(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const queues = store.queues();
  const next = async () => {
    const graph = {
      version: 1,
      snapshot: NOW.toISOString(),
      nodes,
      edges: [],
      repos: ['alpha', 'beta', 'gamma'].map((id) => ({ id, emoji: null, label: id })),
    };
    const r = await readQueueNext(
      {
        home: dir,
        toolsProcess: () => ({ call: async () => ({ structured: graph }) }) as unknown as ProcessClient,
        shipped: {
          read: async () => ({ sources: [], unread: [] }),
          readOpen: async () => ({ sources: [], unread: [] }),
        } as never,
        tasks: async () => new Map(),
        ...(projects ? { projects } : {}),
      },
      queues,
      1,
      named,
    );
    return { ...r, steps: r.frozen ? r.batch!.steps.map((s) => s.step) : [] };
  };
  const done = (step: string) => queues.progress(1, step, { state: 'done', pr: 7 }, NOW);
  return { next, queues, done };
}

describe('F-185-T78 a batch', () => {
  it('takes the steps of its projects in the solution order, and none of another', async () => {
    assert.deepEqual((await queue([C1, B1, A2, A1], ['alpha', 'gamma']).next()).steps, [A1.id, A2.id, C1.id]);
    assert.deepEqual((await queue([C1, B1, A2, A1]).next()).steps, [A1.id, B1.id, A2.id, C1.id], 'as before');
  });

  it('takes a step that came later, and freezes nothing while only another project has work', async () => {
    const nodes = [B1];
    const q = queue(nodes, ['alpha']);
    const none = await q.next();
    assert.equal(none.frozen, false);
    assert.deepEqual(q.queues.keptStuck(1), [{ kind: 'none' }], 'another project gives it no reason');
    nodes.push(A1);
    assert.deepEqual((await q.next()).steps, [A1.id]);
  });

  it('still waits for a step of another project that its own step needs', async () => {
    const tied = { ...A2, dependsOn: [B1.id] } as WorkGraphNode;
    assert.deepEqual((await queue([A1, B1, tied], ['alpha']).next()).steps, [A1.id]);
  });

  it('leaves out a step planned at more than 3 h and says so; one the owner named goes', async () => {
    const big = { ...A1, remainingHours: 4 } as WorkGraphNode;
    const r = await queue([big, A2], ['alpha']).next();
    assert.deepEqual(r.steps, [A2.id]);
    assert.match(r.note, /alpha:F-001-T01 left out: is planned at more than 3 h/);
    assert.deepEqual((await queue([big, A2], ['alpha'], ['F-001-T01']).next()).steps, [A1.id, A2.id]);
  });

  it('reads a named step in its own projects', async () => {
    const other = node('beta:F-001-T02', 9);
    assert.deepEqual((await queue([A1, A2, other], ['alpha'], ['F-001-T02']).next()).steps, [A2.id, A1.id]);
  });
});

describe('F-185-T78 what the form says before the Save', () => {
  const nodes = [
    A1,
    { ...A2, remainingHours: 5 } as WorkGraphNode,
    node('alpha:F-001-T03', 5, { ownerKind: 'check', lane: 'owner' } as never),
    node('alpha:F-001-T04', 6, { dependsOn: [A1.id], state: 'locked' } as never),
    node('alpha:F-001-T05', 7, { status: 'implemented' } as never),
    node('alpha:F-001-T06', 8, { state: 'done' } as never),
    B1,
    C1,
  ];

  it('keeps a project the queue already has, also when it has nothing to start now', () => {
    const built = [A1, node('beta:F-001-T07', 2, { status: 'implemented' } as never)];
    assert.deepEqual(
      projectTakes(built, NOW).map((p) => p.repo),
      ['alpha'],
    );
    assert.deepEqual(projectTakes(built, NOW, ['beta', 'alpha']).slice(1), [
      { repo: 'beta', takes: 0, big: 0, owner: 0, waits: 0 },
    ]);
  });

  it('counts what each project gives now and what is left out', () => {
    assert.deepEqual(projectTakes(nodes, NOW)[0], { repo: 'alpha', takes: 1, big: 1, owner: 1, waits: 1 });
    assert.deepEqual(
      projectTakes(nodes, NOW).map((p) => [p.repo, p.takes]),
      [
        ['alpha', 1],
        ['beta', 1],
        ['gamma', 1],
      ],
    );
  });

  it('names the projects nobody works on: no step in a queue, no job, no session at work', () => {
    const free = (held: string[], jobs: string[], list = nodes) => freeProjects(list, { held, jobs }, NOW);
    assert.deepEqual(free([], []), ['alpha', 'beta', 'gamma']);
    assert.deepEqual(free([B1.id], ['gamma']), ['alpha']);
    const claimed = nodes.map((n) =>
      n.id === 'alpha:F-001-T04' ? { ...n, claim: { owner: 'an invented session', expires: null } } : n,
    ) as WorkGraphNode[];
    assert.deepEqual(free([], [], claimed), ['beta', 'gamma']);
    assert.deepEqual(free([], [], [B1, node('delta:F-1-T01', 9, { ownerKind: 'check' } as never)]), ['beta']);
  });
});

it('F-185-T78: the River plans a queue only from its projects', () => {
  const plan = riverPlan([A1, B1, A2, C1], { queues: 2, projects: new Map([[1, ['beta']]]) });
  const of = (q: number) => plan.filter((b) => b.queue === q).flatMap((b) => b.steps.map((s) => s.id));
  assert.deepEqual(of(1), [B1.id]);
  assert.deepEqual(of(2), [A1.id, A2.id, C1.id]);
});
