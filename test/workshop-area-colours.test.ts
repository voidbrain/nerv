// F-164-T40, B-213: each area's colour, the same token the cards' leading edge uses, shared by the cards and the areas
// panel's legend: the area tokens in turn, by the area ID's first place in the solution area order. Neutral data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AREA_TOKENS, areaTokens, projectChartTones, projectTokens } from '../src/workshop-cards.ts';
import { hoursLeftTree } from '../src/live-index-charts.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

it('gives areas with no place in the solution order the next tokens, by ID, in turn', () => {
  const nodes = [
    { id: 'alpha:F-001-T01', areas: ['docs'], areaRank: null },
    { id: 'alpha:F-001-T02', areas: ['core', 'docs'], areaRank: null },
    { id: 'beta:F-002-T01', areas: [], areaRank: null },
  ];
  assert.deepEqual(
    [...areaTokens(nodes)],
    [
      ['core', AREA_TOKENS[0]],
      ['docs', AREA_TOKENS[1]],
    ],
  );
  const many = Array.from({ length: AREA_TOKENS.length + 1 }, (_, i) => ({
    id: `a:F-00${i}`,
    areas: [`x${i}`],
    areaRank: i,
  }));
  assert.equal(areaTokens(many).get(`x${AREA_TOKENS.length}`), AREA_TOKENS[0], 'in turn');
});

describe('F-164-T85 one colour per project', () => {
  it('keeps NERV orange wherever it is listed; a project the table does not know is muted, with no chart tone', () => {
    const repos = [{ id: 'alpha' }, { id: 'nerv' }, { id: 'coordinator' }];
    const colours = projectTokens(repos);
    assert.equal(colours.get('nerv'), '--orange');
    assert.deepEqual([colours.get('alpha'), colours.get('coordinator')], ['--muted', '--blue']);
    assert.equal(projectChartTones(repos).has('alpha'), false);
    assert.equal(projectTokens([{ id: 'nerv' }]).get('nerv'), '--orange');
  });

  it('gives the sunburst and treemap the same colour for every project', () => {
    const repos = [{ id: 'coordinator' }, { id: 'nerv' }, { id: 'project-harness' }];
    const tokens = projectTokens(repos);
    const tones = projectChartTones(repos);
    assert.equal(tokens.get('nerv'), '--orange');
    assert.equal(tones.get('nerv'), 'orange');
    assert.equal(tokens.get('coordinator'), '--blue');
    assert.equal(tones.get('coordinator'), 'blue');
    assert.equal(tokens.get('project-harness'), '--eva01');
    assert.equal(tones.get('project-harness'), 'violet');

    const step = (id: string, repo: string) =>
      ({
        id,
        repo,
        parent: 'F-001',
        kind: 'step',
        state: 'available',
        area: 'core',
        remainingHours: 2,
      }) as WorkGraphNode;
    const tree = hoursLeftTree([step('coordinator:F-001-T01', 'coordinator'), step('nerv:F-001-T01', 'nerv')], {
      solution: 'Solution',
      project: (r) => r,
      area: (_r, a) => a,
      tone: (r) => tones.get(r),
    });
    assert.equal(tree?.children?.find((c) => c.label === 'nerv')?.tone, 'orange');
    assert.equal(tree?.children?.find((c) => c.label === 'coordinator')?.tone, 'blue');
  });
});

describe('B-271 a fixed colour per project', () => {
  // The solution's nine projects, as the index lists them.
  const SOLUTION = [
    'coordinator',
    'nerv',
    'gauntlet-protocol',
    'project-harness',
    'fpvbuddy',
    'grover',
    'openbando',
    'hobo',
    'bricks',
  ];
  const list = (ids: readonly string[]) => ids.map((id) => ({ id }));

  it('gives a project the same token and chart tone whatever list it is in', () => {
    const tokens = projectTokens(list(SOLUTION));
    const tones = projectChartTones(list(SOLUTION));
    for (const id of SOLUTION) {
      assert.equal(projectTokens(list([id])).get(id), tokens.get(id), `${id} alone`);
      assert.equal(projectTokens(list([...SOLUTION].reverse())).get(id), tokens.get(id), `${id} reversed`);
      assert.equal(projectChartTones(list([id])).get(id), tones.get(id), `${id} tone alone`);
    }
  });

  it("gives no two of the solution's projects the same token", () => {
    const tokens = projectTokens(list(SOLUTION));
    assert.equal(new Set(tokens.values()).size, SOLUTION.length, JSON.stringify([...tokens]));
  });
});

describe('B-213 an area keeps one colour of its own', () => {
  const step = (id: string, areas: string[], areaRank: number | null) => ({
    id,
    areas,
    area: areas[0] ?? 'misc',
    areaRank,
  });
  const nodes = [
    step('alpha:F-001-T01', ['docs'], 2),
    step('alpha:F-001-T02', ['core'], 1),
    step('beta:F-002-T01', ['docs'], 5),
    step('beta:F-002-T02', ['maintenance'], 3),
    step('gamma:F-003-T01', ['maintenance'], 7),
  ];

  it('gives each area ID its colour by its first place in the solution area order, never by the queue', () => {
    const colours = areaTokens(nodes);
    assert.deepEqual(
      [...colours],
      [
        ['core', AREA_TOKENS[0]],
        ['docs', AREA_TOKENS[1]],
        ['maintenance', AREA_TOKENS[2]],
      ],
    );
    // The same nodes in another queue order give the same colours.
    assert.deepEqual([...areaTokens([...nodes].reverse())].sort(), [...colours].sort());
  });

  it('keeps the state colours for the state dot', () => {
    assert.equal(AREA_TOKENS.includes('--ok' as never), false);
    assert.equal(AREA_TOKENS.includes('--warn' as never), false);
  });
});
