// F-164-T25: the areas panel's pure parts: the solution_areas answer read in its contract shape, the Now lane, and
// the area filter a click sets or clears.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { areaFilterAfter, areaPositions, nowLane, readSolutionAreasAnswer } from '../src/workshop-areas.ts';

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
  it('the Now lane lists pinned steps by placement, each with its home area', () => {
    const lane = nowLane([
      node('alpha:F-001-T02', 'core', true, 2),
      node('alpha:F-001-T01', 'core', false, 1),
      node('beta:F-003-T01', 'docs', true, 1),
    ]);
    assert.deepEqual(
      lane.map((n) => [n.id, n.home]),
      [
        ['beta:F-003-T01', 'beta:docs'],
        ['alpha:F-001-T02', 'alpha:core'],
      ],
    );
  });
  it('a click filters to the area; the same click clears it; another area switches', () => {
    const none = { repo: '', area: '' };
    const core = areaFilterAfter(none, 'beta:core');
    assert.deepEqual(core, { repo: 'beta', area: 'core' });
    assert.deepEqual(areaFilterAfter(core, 'beta:core'), none);
    assert.deepEqual(areaFilterAfter(core, 'alpha:docs'), { repo: 'alpha', area: 'docs' });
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

  it('numbers the area nodes in queue order; nodes the order does not name follow by ID', () => {
    const at = areaPositions(['alpha:F-003', 'alpha:F-002', 'beta:F-004', 'alpha:F-001'], nodes, 'alpha:api');
    assert.deepEqual(
      [...at],
      [
        ['alpha:F-003', 1],
        ['alpha:F-001', 2],
        ['alpha:F-005', 3],
      ],
    );
  });

  it('is empty without an area', () => {
    assert.equal(areaPositions(['alpha:F-001'], nodes, '').size, 0);
  });
});
