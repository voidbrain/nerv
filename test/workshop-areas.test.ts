// F-164-T25: the areas panel's pure parts: the solution_areas answer read in its contract shape, the Now lane, and
// F-164-T36: the place inside the picked area.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  areaHereCounts,
  areaPositions,
  namedStep,
  nowLane,
  joinSameAreas,
  pickAreas,
  readSolutionAreasAnswer,
  splitFinishedAreas,
} from '../src/workshop-areas.ts';

describe('F-164-T25 solution_areas answer', () => {
  it('reads areas in rank order and the problems; an unknown area shows its id as the title', () => {
    const v = readSolutionAreasAnswer({
      items: [
        { rank: 2, ref: 'alpha:x', repo: 'alpha', id: 'x', known: false, title: null, done: 0, open: 1, hoursLeft: 1 },
        {
          rank: 1,
          ref: 'beta:core',
          repo: 'beta',
          id: 'core',
          known: true,
          title: 'Core',
          done: 1,
          open: 2,
          hoursLeft: 2.5,
        },
      ],
      problems: ['p'],
    });
    assert.deepEqual(
      v.areas.map((a) => [a.ref, a.title, a.done, a.open, a.hoursLeft]),
      [
        ['beta:core', 'Core', 1, 2, 2.5],
        ['alpha:x', 'x', 0, 1, 1],
      ],
    );
    assert.deepEqual(v.problems, ['p']);
    assert.deepEqual(
      v.areas.map((a) => a.implemented),
      [0, 0],
      'F-166-T34: an index without implemented reads 0',
    );
    const withVerify = readSolutionAreasAnswer({
      items: [
        { rank: 1, ref: 'beta:core', known: true, title: 'Core', done: 1, implemented: 3, open: 2, hoursLeft: 2 },
      ],
    });
    assert.equal(withVerify.areas[0]!.implemented, 3, 'F-166-T34: the implemented steps are read apart');
  });
  it('refuses a malformed answer', () => {
    for (const bad of [null, {}, { items: [{ ref: 'no colon' }] }, { items: [], problems: 'x' }])
      assert.throws(() => readSolutionAreasAnswer(bad), Error);
  });
});

describe('F-164-T25 Now lane and area filter', () => {
  const node = (id: string, area: string, pinned: boolean, placement: number | null) => ({
    id,
    repo: id.split(':')[0]!,
    title: `Invented ${id}`,
    area,
    pinned,
    placement,
  });
  it('the Now lane lists pinned steps by placement', () => {
    const lane = nowLane([
      node('alpha:F-001-T02', 'core', true, 2),
      node('alpha:F-001-T01', 'core', false, 1),
      node('beta:F-003-T01', 'docs', true, 1),
    ]);
    assert.deepEqual(
      lane.map((n) => n.id),
      ['beta:F-003-T01', 'alpha:F-001-T02'],
    );
  });
  it('B-650: a step is named by its project, its area and its title, never by its reference', () => {
    const repos = [
      { id: 'alpha', emoji: '🚦', label: 'Greenhouse' },
      { id: 'beta', emoji: null, label: 'Harbour' },
    ];
    const areas = [{ repo: 'alpha', id: 'core', title: 'Glass and light' }];
    assert.deepEqual(namedStep(node('alpha:F-001-T02', 'core', true, 2), repos, areas), {
      icon: '🚦',
      project: 'Greenhouse',
      area: 'Glass and light',
      title: 'Invented alpha:F-001-T02',
    });
    const other = namedStep(node('beta:F-003-T01', 'core', true, 1), repos, areas);
    assert.deepEqual([other.icon, other.project, other.area], ['', 'Harbour', 'core']);
  });
});

describe('B-223 a step to verify leaves the Now lane', () => {
  it('leaves out a pinned step that is implemented and waits to be verified', () => {
    const base = { repo: 'alpha', title: 'Invented', area: 'core', pinned: true, state: 'available' };
    const lane = nowLane([
      { ...base, id: 'alpha:F-001-T01', placement: 1, status: 'implemented' },
      { ...base, id: 'alpha:F-001-T02', placement: 2, status: 'planned' },
    ]);
    assert.deepEqual(
      lane.map((n) => n.id),
      ['alpha:F-001-T02'],
    );
  });
});

describe('F-164-T25 work_graph nodes carry pinned and placement (coordinator:F-035-T06)', () => {
  it('reads them, and defaults an older index to unpinned with no placement', async () => {
    const { readWorkGraphAnswer } = await import('../src/live-index.ts');
    const node = (extra: Record<string, unknown>) => ({
      id: 'alpha:F-001-T01',
      repo: 'alpha',
      state: 'available',
      ...extra,
    });
    const read = (n: Record<string, unknown>) =>
      readWorkGraphAnswer({ version: 1, nodes: [node(n)], edges: [], problems: [] }).nodes[0]!;
    assert.deepEqual(
      [read({ pinned: true, placement: 3 }).pinned, read({ pinned: true, placement: 3 }).placement],
      [true, 3],
    );
    assert.deepEqual([read({}).pinned, read({}).placement], [false, null]);
  });
});

describe('F-164-T36 the place inside the picked area', () => {
  const n = (id: string, area: string) => ({ id, repo: id.split(':')[0]!, area });
  const nodes = [
    n('alpha:F-001', 'api'),
    n('alpha:F-002', 'ui'),
    n('alpha:F-003', 'api'),
    n('beta:F-004', 'api'),
    n('alpha:F-005', 'api'),
  ];

  // B-208-T01 (owner 2026-12-04, deliberate change: "maybe can use 1/13"): each place also carries its area's count.
  it('numbers the area nodes in queue order; nodes the order does not name follow by ID', () => {
    const at = areaPositions(['alpha:F-003', 'alpha:F-002', 'beta:F-004', 'alpha:F-001'], nodes, ['alpha:api']);
    assert.deepEqual(
      [...at],
      [
        ['alpha:F-003', { n: 1, of: 3 }],
        ['alpha:F-001', { n: 2, of: 3 }],
        ['alpha:F-005', { n: 3, of: 3 }],
      ],
    );
  });

  it('is empty without an area', () => {
    assert.equal(areaPositions(['alpha:F-001'], nodes, []).size, 0);
  });

  // F-164-T39 (owner 2026-12-04, "shift click areas will multiselect"): with several areas picked, each card keeps its
  // place in its own area.
  it('numbers each picked area on its own', () => {
    const at = areaPositions(['alpha:F-003', 'alpha:F-002', 'beta:F-004', 'alpha:F-001'], nodes, [
      'alpha:api',
      'alpha:ui',
    ]);
    assert.deepEqual([...at].sort(), [
      ['alpha:F-001', { n: 2, of: 3 }],
      ['alpha:F-002', { n: 1, of: 1 }],
      ['alpha:F-003', { n: 1, of: 3 }],
      ['alpha:F-005', { n: 3, of: 3 }],
    ]);
  });
});

// F-164-T39 (owner 2026-12-04): a click picks one area (again: none); Shift adds an area to the pick or takes it out.
describe('F-164-T39 picking areas', () => {
  it('picks one area with a click, and clears it with the same click', () => {
    assert.deepEqual(pickAreas([], 'alpha:api', false), ['alpha:api']);
    assert.deepEqual(pickAreas(['alpha:api'], 'alpha:api', false), []);
    assert.deepEqual(pickAreas(['alpha:api', 'beta:ui'], 'alpha:api', false), ['alpha:api']);
    assert.deepEqual(pickAreas(['alpha:api'], 'beta:ui', false), ['beta:ui']);
  });

  it('adds or takes out an area with Shift', () => {
    assert.deepEqual(pickAreas(['alpha:api'], 'beta:ui', true), ['alpha:api', 'beta:ui']);
    assert.deepEqual(pickAreas(['alpha:api', 'beta:ui'], 'alpha:api', true), ['beta:ui']);
    assert.deepEqual(pickAreas([], 'beta:ui', true), ['beta:ui']);
  });
});

describe('one area, several projects', () => {
  const part = (rank: number, repo: string, id: string, title: string, n: number) => ({
    rank,
    ref: `${repo}:${id}`,
    repo,
    id,
    title,
    known: true,
    done: n,
    implemented: n,
    open: n,
    hoursLeft: n + 0.5,
  });

  it('is one card with the totals, at the place of its first part', () => {
    const cards = joinSameAreas([
      part(1, 'alpha', 'rules', 'Rules enforced', 1),
      part(2, 'beta', 'speed', 'Speed', 5),
      part(3, 'beta', 'rules', 'Rules enforced', 2),
    ]);
    assert.deepEqual(
      cards.map((c) => [c.title, c.refs, c.repos, c.done, c.implemented, c.open, c.hoursLeft]),
      [
        ['Rules enforced', ['alpha:rules', 'beta:rules'], ['alpha', 'beta'], 3, 3, 3, 4],
        ['Speed', ['beta:speed'], ['beta'], 5, 5, 5, 5.5],
      ],
    );
  });

  it('stays two cards when only the ID or only the title is the same', () => {
    const cards = joinSameAreas([
      part(1, 'alpha', 'upkeep', 'Audits and tests', 1),
      part(2, 'beta', 'upkeep', 'Licences', 1),
      part(3, 'beta', 'checks', 'Audits and tests', 1),
    ]);
    assert.equal(cards.length, 3);
  });

  it('is picked and left whole', () => {
    const refs = ['alpha:rules', 'beta:rules'];
    assert.deepEqual(pickAreas([], refs, false), refs);
    assert.deepEqual(pickAreas(refs, refs, false), []);
    assert.deepEqual(pickAreas(['beta:speed'], refs, true), ['beta:speed', ...refs]);
    assert.deepEqual(pickAreas(['alpha:rules'], refs, true), refs);
    assert.deepEqual(pickAreas(['beta:speed', ...refs], refs, true), ['beta:speed']);
  });
});

describe('B-254 view-aware area counts and F-164-T96 finished areas split', () => {
  it('returns null when unfiltered, and counts open steps in Your turn or search', () => {
    const nodes = [
      { id: 'alpha:F-001-T01', repo: 'alpha', area: 'core', state: 'available', ownerKind: 'decision' },
      { id: 'alpha:F-001-T02', repo: 'alpha', area: 'core', state: 'available', ownerKind: null },
      { id: 'alpha:F-001-T03', repo: 'alpha', area: 'core', state: 'done', ownerKind: 'decision' },
      { id: 'alpha:F-002-T01', repo: 'alpha', area: 'other', state: 'locked', ownerKind: null },
    ];
    const matches = (n: { id: string }, found: ReadonlySet<string>) => found.has(n.id);
    assert.equal(areaHereCounts(nodes, { todo: false, found: null, matches }), null);
    assert.deepEqual([...(areaHereCounts(nodes, { todo: true, found: null, matches }) ?? [])], [['alpha:core', 1]]);
    assert.deepEqual(
      [
        ...(areaHereCounts(nodes, { todo: false, found: new Set(['alpha:F-001-T02', 'alpha:F-001-T03']), matches }) ??
          []),
      ],
      [['alpha:core', 1]],
    );
  });

  it('moves areas with 0 open steps to finished and brings them back when open > 0', () => {
    const mk = (id: string, open: number) => ({
      rank: 1,
      ref: `alpha:${id}`,
      repo: 'alpha',
      id,
      title: id,
      known: true,
      done: 5,
      implemented: 0,
      open,
      hoursLeft: open * 2,
    });
    const first = splitFinishedAreas([mk('core', 3), mk('speed', 0), mk('docs', 1)]);
    assert.deepEqual(
      first.active.map((a) => a.id),
      ['core', 'docs'],
    );
    assert.deepEqual(
      first.finished.map((a) => a.id),
      ['speed'],
    );
    const reopened = splitFinishedAreas([mk('core', 3), mk('speed', 1), mk('docs', 1)]);
    assert.deepEqual(
      reopened.active.map((a) => a.id),
      ['core', 'speed', 'docs'],
    );
    assert.deepEqual(reopened.finished, []);
  });
});
