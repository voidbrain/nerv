// F-164-T29: the Workshop graph's other layouts, pure parts. Matrix: rows by area or project, columns by state or the
// Kanban preset (owner 2026-12-04, "ok": In PR is a step whose task names an open PR, In progress a step with a
// running NERV coding job, Planned every other open step, Done done), flow and dependency lines as in the tree.
// Treemap: rectangles per project, area and record, each step's area sized by its hours left. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readWorkGraphAnswer, type WorkGraphNode } from '../src/live-index.ts';
import { kanbanColumn, layoutMatrix, layoutTreemap, treemapColourKey } from '../web/src/work-graph-layout.ts';

const node = (id: string, extra: Record<string, unknown> = {}): WorkGraphNode =>
  readWorkGraphAnswer({
    version: 1,
    nodes: [
      {
        id,
        repo: id.split(':')[0],
        parent: id.split(':')[1]!.slice(0, 5),
        state: 'available',
        areas: ['core'],
        remainingHours: 2,
        ...extra,
        // The index sends the first tag as the area, as coordinator:F-035-T02 does.
        area: ((extra.areas as string[] | undefined) ?? ['core'])[0],
      },
    ],
    edges: [],
  }).nodes[0]!;

const A1 = node('alpha:F-001-T01');
const A2 = node('alpha:F-001-T02', { state: 'locked', prs: [{ number: 4, state: 'open', ci: 'pending' }] });
const A3 = node('alpha:F-002-T01', { state: 'done', areas: ['docs'], prs: [{ number: 3, state: 'merged', ci: null }] });
const B1 = node('beta:F-010-T01', { state: 'locked', remainingHours: 4 });
const NODES = [A1, A2, A3, B1];
const ORDER = ['alpha:F-001-T01', 'beta:F-010-T01', 'alpha:F-001-T02', 'alpha:F-002-T01'];
const EDGES = [{ from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false }];
const RUNNING = new Set(['beta:F-010-T01']);

// F-185-T06: Matrix rows by queue (NERV's queue state; steps in no queue last) and by lane (who runs the step).
describe('F-185-T06 matrix rows by queue and lane', () => {
  it('rows by queue in queue order, a step in no queue under none', () => {
    const queues = new Map([
      ['beta:F-010-T01', 2],
      ['alpha:F-001-T02', 1],
    ]);
    const m = layoutMatrix(NODES, EDGES, ORDER, 'queue', 'state', RUNNING, Infinity, undefined, queues);
    assert.deepEqual(
      m.heads.filter((h) => h.kind === 'row').map((h) => h.key),
      ['none', '2', '1'],
    );
  });

  it('rows by lane: the lane the index gives each step', () => {
    const owner = node('alpha:F-003-T01', { lane: 'owner' });
    const m = layoutMatrix([A1, owner], [], [A1.id, owner.id], 'lane', 'state', RUNNING);
    assert.deepEqual(
      m.heads.filter((h) => h.kind === 'row').map((h) => h.key),
      ['agent', 'owner'],
    );
  });
});

describe('F-164-T29 matrix', () => {
  it('reads the PRs a node lists; an older index sends none', () => {
    assert.deepEqual(A2.prs, [{ number: 4, state: 'open', ci: 'pending' }]);
    assert.deepEqual(A1.prs, []);
  });

  it('sorts a step into the Kanban preset: done, then a running job, then an open PR, else planned', () => {
    assert.equal(kanbanColumn(A1, RUNNING), 'planned');
    assert.equal(kanbanColumn(A2, RUNNING), 'pr');
    assert.equal(kanbanColumn(A3, RUNNING), 'done');
    assert.equal(kanbanColumn(B1, RUNNING), 'progress');
    assert.equal(kanbanColumn({ ...A2, id: 'beta:F-010-T01' }, RUNNING), 'progress');
  });

  it('lays rows by area in queue order and every Kanban column, cards of a cell stacked in queue order', () => {
    const m = layoutMatrix(NODES, EDGES, ORDER, 'area', 'kanban', RUNNING);
    const heads = (kind: string) => m.heads.filter((h) => h.kind === kind).map((h) => h.key);
    assert.deepEqual(heads('row'), ['alpha:core', 'beta:core', 'alpha:docs']);
    // F-164-T59 added the To verify column (deliberate).
    assert.deepEqual(heads('col'), ['planned', 'progress', 'pr', 'verify', 'done']);
    const at = (id: string) => m.nodes.find((p) => p.node.id === id)!;
    const col = (key: string) => m.heads.find((h) => h.kind === 'col' && h.key === key)!;
    const row = (key: string) => m.heads.find((h) => h.kind === 'row' && h.key === key)!;
    for (const [id, c, r] of [
      ['alpha:F-001-T01', 'planned', 'alpha:core'],
      ['alpha:F-001-T02', 'pr', 'alpha:core'],
      ['beta:F-010-T01', 'progress', 'beta:core'],
      ['alpha:F-002-T01', 'done', 'alpha:docs'],
    ] as const) {
      assert.equal(at(id).x, col(c).x, id);
      assert.ok(at(id).y >= row(r).y && at(id).y + at(id).height <= row(r).y + row(r).height, id);
    }
    // Ranks stay the queue's; both kinds of line are drawn.
    assert.deepEqual(
      ORDER.map((id) => at(id).rank),
      [1, 2, 3, 4],
    );
    assert.deepEqual([...new Set(m.edges.map((e) => e.kind))].sort(), ['dependency', 'flow']);
  });

  it('stacks two cards of one cell; rows by project and columns by state', () => {
    const m = layoutMatrix(NODES, EDGES, ORDER, 'project', 'state', RUNNING);
    assert.deepEqual(
      m.heads.filter((h) => h.kind === 'row').map((h) => h.key),
      ['alpha', 'beta'],
    );
    assert.deepEqual(
      m.heads.filter((h) => h.kind === 'col').map((h) => h.key),
      // B-230 added the To verify column to the columns by State (deliberate: owner 2026-12-05).
      ['available', 'verify', 'locked', 'blocked', 'done'],
    );
    const two = layoutMatrix([A1, { ...A2, state: 'available' as const }], [], ORDER, 'area', 'state', RUNNING);
    const [p, q] = two.nodes;
    assert.equal(p!.x, q!.x);
    assert.ok(q!.y >= p!.y + p!.height);
  });
});

describe('B-230 columns by State', () => {
  it('puts an implemented step (to verify) in the To verify column, never Available', () => {
    const V = node('alpha:F-001-T03', { status: 'implemented' });
    const m = layoutMatrix([A1, V], [], ['alpha:F-001-T01', 'alpha:F-001-T03'], 'area', 'state', RUNNING);
    const col = (key: string) => m.heads.find((h) => h.kind === 'col' && h.key === key)!;
    const at = (id: string) => m.nodes.find((p) => p.node.id === id)!;
    assert.equal(at('alpha:F-001-T03').x, col('verify').x);
    assert.equal(at('alpha:F-001-T01').x, col('available').x);
  });
});

// F-164-T55 changed the requirement (owner 2026-12-04, "Drill-down"): F-164-T29 nested every project, area, record and
// step on one canvas, about 500 boxes the owner could not read; now each level shows alone and a click opens the next.
describe('F-164-T55 treemap drill-down', () => {
  const inside = (t: { x: number; y: number; width: number; height: number }) =>
    t.x >= 0 && t.y >= 0 && t.x + t.width <= 800 + 0.01 && t.y + t.height <= 400 + 0.01 && t.width > 0 && t.height > 0;
  const size = (t: { width: number; height: number }) => t.width * t.height;

  it('shows the projects first, each sized by its hours left, with no step and no lines', () => {
    const t = layoutTreemap([A1, A2, B1], 800, 400, []);
    assert.deepEqual(t.edges, []);
    assert.deepEqual(t.nodes, []);
    assert.deepEqual(t.heads.map((h) => `${h.kind} ${h.key}`).sort(), ['project alpha', 'project beta']);
    assert.ok(t.heads.every(inside));
    const [alpha, beta] = ['alpha', 'beta'].map((k) => size(t.heads.find((h) => h.key === k)!));
    assert.ok(Math.abs(alpha! - beta!) < 1, "beta's 4 h against alpha's 2 h + 2 h: the same space");
    assert.deepEqual(layoutTreemap([], 800, 400, []).heads, []);
  });

  it("opens a project's areas, then an area's records, then a record's steps", () => {
    const areas = layoutTreemap(NODES, 800, 400, ['alpha']);
    assert.deepEqual(areas.heads.map((h) => `${h.kind} ${h.key}`).sort(), ['area alpha:core', 'area alpha:docs']);
    assert.deepEqual(areas.nodes, []);
    const records = layoutTreemap(NODES, 800, 400, ['alpha', 'alpha:core']);
    assert.deepEqual(
      records.heads.map((h) => `${h.kind} ${h.key}`),
      ['record alpha:F-001'],
    );
    const steps = layoutTreemap(NODES, 800, 400, ['alpha', 'alpha:core', 'alpha:F-001']);
    assert.deepEqual(steps.heads, []);
    assert.deepEqual(steps.nodes.map((p) => p.node.id).sort(), ['alpha:F-001-T01', 'alpha:F-001-T02']);
    assert.ok(steps.nodes.every(inside));
    assert.ok(Math.abs(size(steps.nodes[0]!) - size(steps.nodes[1]!)) < 1, 'two 2 h steps share the space evenly');
    // A path nothing matches any more (a filter changed) shows nothing rather than another project's boxes.
    assert.deepEqual(layoutTreemap(NODES, 800, 400, ['gamma']).heads, []);
  });

  it('keeps boxes near square, splitting along the longer side', () => {
    const many = Array.from({ length: 8 }, (_, i) => node(`r${i}:F-00${i}-T01`));
    const t = layoutTreemap(many, 800, 400, []);
    assert.equal(t.heads.length, 8);
    for (const h of t.heads)
      assert.ok(Math.max(h.width / h.height, h.height / h.width) <= 3, `${h.key} is not a sliver`);
  });
});

describe('F-164-T74 treemap colours', () => {
  it('colours every box by its project', () => {
    assert.equal(treemapColourKey('project', { kind: 'project', key: 'alpha' }, []), 'alpha');
    assert.equal(treemapColourKey('project', { kind: 'area', key: 'alpha:core' }, ['alpha']), 'alpha');
    assert.equal(treemapColourKey('project', { kind: 'record', key: 'beta:F-010' }, ['beta', 'beta:core']), 'beta');
    assert.equal(treemapColourKey('project', A1, ['alpha', 'alpha:core', 'alpha:F-001']), 'alpha');
  });

  it('colours by first-level area from the area level down; a project box holds many, so none', () => {
    assert.equal(treemapColourKey('area', { kind: 'project', key: 'alpha' }, []), null);
    assert.equal(treemapColourKey('area', { kind: 'area', key: 'alpha:docs' }, ['alpha']), 'docs');
    assert.equal(treemapColourKey('area', { kind: 'record', key: 'alpha:F-001' }, ['alpha', 'alpha:core']), 'core');
    assert.equal(treemapColourKey('area', A3, ['alpha', 'alpha:docs', 'alpha:F-002']), 'docs');
  });
});

describe('F-164-T80 treemap colours by category', () => {
  const C1 = node('alpha:F-001-T01', { category: 'code' });
  const C2 = node('alpha:F-001-T02', { category: 'code' });
  const C3 = node('alpha:F-002-T01', { category: 'docs', areas: ['docs'] });
  const C4 = node('alpha:F-002-T02', { areas: ['docs'] });
  const C5 = node('beta:F-010-T01', { category: 'owner-check' });
  const ALL = [C1, C2, C3, C4, C5];
  it("colours a step by its category, and a project, area or record box by its steps' most common one", () => {
    assert.equal(treemapColourKey('category', C3, ['alpha', 'alpha:docs', 'alpha:F-002'], ALL), 'docs');
    assert.equal(treemapColourKey('category', C4, ['alpha', 'alpha:docs', 'alpha:F-002'], ALL), null, 'no category');
    assert.equal(treemapColourKey('category', { kind: 'project', key: 'alpha' }, [], ALL), 'code');
    assert.equal(treemapColourKey('category', { kind: 'project', key: 'beta' }, [], ALL), 'owner-check');
    assert.equal(treemapColourKey('category', { kind: 'area', key: 'alpha:docs' }, ['alpha'], ALL), 'docs');
    assert.equal(
      treemapColourKey('category', { kind: 'record', key: 'alpha:F-001' }, ['alpha', 'alpha:core'], ALL),
      'code',
    );
  });
  it("breaks a tie by the categories' order", () => {
    const tie = [node('alpha:F-003-T01', { category: 'docs' }), node('alpha:F-003-T02', { category: 'code' })];
    assert.equal(
      treemapColourKey('category', { kind: 'record', key: 'alpha:F-003' }, ['alpha', 'alpha:core'], tie),
      'code',
    );
  });
});

describe('F-164-T84 treemap size', () => {
  it('sizes boxes by hours left by default, or one per step', () => {
    const area = (l: ReturnType<typeof layoutTreemap>, key: string) => {
      const h = l.heads.find((x) => x.key === key)!;
      return h.width * h.height;
    };
    // alpha: three steps, 2 + 2 + 0.25 h (one done); beta: one step of 4 h
    const byHours = layoutTreemap(NODES, 400, 300, []);
    assert.ok(area(byHours, 'beta') < area(byHours, 'alpha'));
    const bySteps = layoutTreemap(NODES, 400, 300, [], 'steps');
    assert.equal(Math.round(area(bySteps, 'alpha') / area(bySteps, 'beta')), 3);
  });
});

// F-164-T06: a column or lane folds into one block per cell with its counts and hours (agent, owner) and owner checks.
describe('F-164-T06 collapsed columns and lanes', () => {
  const O1 = node('alpha:F-003-T01', { state: 'available', agentHours: 0, ownerHours: 1, ownerKind: 'decision' });
  const W = [
    node('alpha:F-001-T01', { agentHours: 2, ownerHours: 0 }),
    node('alpha:F-001-T02', { state: 'locked', agentHours: 3, ownerHours: 0.5 }),
    O1,
    node('beta:F-010-T01', { state: 'locked', agentHours: 4, ownerHours: 0 }),
  ];
  const order = W.map((n) => n.id);

  it('a collapsed column places no card and a recap per lane, narrower than the others', () => {
    const open = layoutMatrix(W, [], order, 'area', 'state', new Set());
    const m = layoutMatrix(W, [], order, 'area', 'state', new Set(), Infinity, {
      cols: new Set(['locked']),
      rows: new Set(),
    });
    assert.ok(!m.nodes.some((p) => p.node.state === 'locked'), 'no locked card');
    const col = (l: typeof m, k: string) => l.heads.find((h) => h.kind === 'col' && h.key === k)!;
    assert.ok(col(m, 'locked').width < col(open, 'locked').width, 'narrower');
    assert.deepEqual(
      m.recaps.map((r) => [r.row, r.col, r.steps, r.agentHours, r.ownerHours, r.ownerChecks]),
      [
        ['alpha:core', 'locked', 1, 3, 0.5, 0],
        ['beta:core', 'locked', 1, 4, 0, 0],
      ],
    );
    assert.deepEqual(open.recaps, [], 'nothing collapsed, no recap');
  });

  it('a collapsed lane places no card and a recap per column that has steps, one card high', () => {
    const m = layoutMatrix(W, [], order, 'area', 'state', new Set(), Infinity, {
      cols: new Set(),
      rows: new Set(['alpha:core']),
    });
    assert.ok(!m.nodes.some((p) => p.node.repo === 'alpha'), 'no card of the lane');
    assert.deepEqual(
      m.recaps.map((r) => [r.row, r.col, r.steps, r.agentHours, r.ownerHours, r.ownerChecks]),
      [
        ['alpha:core', 'available', 2, 2, 1, 1],
        ['alpha:core', 'locked', 1, 3, 0.5, 0],
      ],
    );
    const lane = m.heads.find((h) => h.kind === 'row' && h.key === 'alpha:core')!;
    assert.ok(lane.height <= m.recaps[0]!.height, 'one block high');
  });
});

// F-198-T03 (owner 2026-12-09): Kanban rows, the Treemap and the Tree group by macro-area beside project and area; a
// step with no macro-area stands under "unmapped". Neutral invented data.
describe('F-198-T03 grouping by macro-area', () => {
  const M1 = node('alpha:F-001-T01', { macroArea: 'ui-bricks' });
  const M2 = node('beta:F-010-T01', { macroArea: 'ui-bricks', remainingHours: 4 });
  const M3 = node('alpha:F-002-T01', { macroArea: 'index-planning', areas: ['docs'] });
  const M4 = node('gamma:F-020-T01');
  const ALL = [M1, M2, M3, M4];
  const IDS = ALL.map((n) => n.id);

  it('rows by macro-area in queue order, a step with none under unmapped', () => {
    const m = layoutMatrix(ALL, [], IDS, 'macro', 'state', RUNNING);
    assert.deepEqual(
      m.heads.filter((h) => h.kind === 'row').map((h) => h.key),
      ['ui-bricks', 'index-planning', 'unmapped'],
    );
  });

  it('a treemap by macro-area opens a macro-area to its projects, then areas, records and steps', () => {
    const top = layoutTreemap(ALL, 800, 400, [], 'hours', 'macro');
    assert.deepEqual(top.heads.map((h) => `${h.kind} ${h.key}`).sort(), [
      'macro index-planning',
      'macro ui-bricks',
      'macro unmapped',
    ]);
    const projects = layoutTreemap(ALL, 800, 400, ['ui-bricks'], 'hours', 'macro');
    assert.deepEqual(projects.heads.map((h) => `${h.kind} ${h.key}`).sort(), ['project alpha', 'project beta']);
    const areas = layoutTreemap(ALL, 800, 400, ['ui-bricks', 'alpha'], 'hours', 'macro');
    assert.deepEqual(
      areas.heads.map((h) => `${h.kind} ${h.key}`),
      ['area alpha:core'],
    );
    const steps = layoutTreemap(ALL, 800, 400, ['ui-bricks', 'alpha', 'alpha:core', 'alpha:F-001'], 'hours', 'macro');
    assert.deepEqual(
      steps.nodes.map((p) => p.node.id),
      ['alpha:F-001-T01'],
    );
    // By project (the default) the levels stay project › area › record.
    assert.deepEqual(
      layoutTreemap(ALL, 800, 400, ['alpha']).heads.map((h) => h.kind),
      ['area', 'area'],
    );
  });

  it('colours a macro-area box by category from its steps, and by area from the area level under it', () => {
    assert.equal(treemapColourKey('project', { kind: 'macro', key: 'ui-bricks' }, []), null);
    assert.equal(treemapColourKey('area', { kind: 'macro', key: 'ui-bricks' }, []), null);
    assert.equal(
      treemapColourKey('area', { kind: 'record', key: 'alpha:F-001' }, ['ui-bricks', 'alpha', 'alpha:core']),
      'core',
    );
    const coded = [node('alpha:F-001-T01', { macroArea: 'ui-bricks', category: 'code' })];
    assert.equal(treemapColourKey('category', { kind: 'macro', key: 'ui-bricks' }, [], coded), 'code');
  });
});
