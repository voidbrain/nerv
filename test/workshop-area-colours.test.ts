// F-164-T40: each area's colour, the same token the cards' leading edge uses, shared by the cards and the areas
// panel's legend: the theme's area tokens in turn, in the order the areas first appear in the queue. Neutral data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AREA_TOKENS, areaTokens, projectChartTones, projectTokens } from '../src/workshop-cards.ts';
import { hoursLeftTree } from '../src/live-index-charts.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

it('gives each area a token in the order the areas first appear in the queue', () => {
  const nodes = [
    { id: 'alpha:F-001-T01', areas: ['docs'] },
    { id: 'alpha:F-001-T02', areas: ['core', 'docs'] },
    { id: 'beta:F-002-T01', areas: [] },
  ];
  const m = areaTokens(['alpha:F-001-T02', 'beta:F-002-T01', 'alpha:F-001-T01', 'gone:F-009-T01'], nodes);
  assert.deepEqual(
    [...m],
    [
      ['core', AREA_TOKENS[0]],
      ['docs', AREA_TOKENS[1]],
    ],
  );
  const many = Array.from({ length: AREA_TOKENS.length + 1 }, (_, i) => ({ id: `a:F-00${i}`, areas: [`x${i}`] }));
  assert.equal(
    areaTokens(
      many.map((n) => n.id),
      many,
    ).get(`x${AREA_TOKENS.length}`),
    AREA_TOKENS[0],
    'in turn',
  );
});

describe('F-164-T85 one colour per project', () => {
  it('keeps NERV orange wherever it is listed; the others take the other tokens in turn without reusing orange', () => {
    const repos = [{ id: 'alpha' }, { id: 'nerv' }, { id: 'beta' }];
    const colours = projectTokens(repos);
    assert.equal(colours.get('nerv'), '--orange');
    assert.deepEqual([colours.get('alpha'), colours.get('beta')], ['--blue', '--eva01']);
    assert.equal(projectTokens([{ id: 'nerv' }]).get('nerv'), '--orange');
  });

  it('gives the sunburst and treemap the same colour for every project', () => {
    const repos = [{ id: 'alpha' }, { id: 'nerv' }, { id: 'beta' }];
    const tokens = projectTokens(repos);
    const tones = projectChartTones(repos);
    assert.equal(tokens.get('nerv'), '--orange');
    assert.equal(tones.get('nerv'), 'orange');
    assert.equal(tokens.get('alpha'), '--blue');
    assert.equal(tones.get('alpha'), 'blue');
    assert.equal(tokens.get('beta'), '--eva01');
    assert.equal(tones.get('beta'), 'violet');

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
    const tree = hoursLeftTree([step('alpha:F-001-T01', 'alpha'), step('nerv:F-001-T01', 'nerv')], {
      solution: 'Solution',
      project: (r) => r,
      area: (_r, a) => a,
      tone: (r) => tones.get(r),
    });
    assert.equal(tree?.children?.find((c) => c.label === 'nerv')?.tone, 'orange');
    assert.equal(tree?.children?.find((c) => c.label === 'alpha')?.tone, 'blue');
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
