// F-164-T40: each area's colour, the same token the cards' leading edge uses, shared by the cards and the areas
// panel's legend: the theme's area tokens in turn, in the order the areas first appear in the queue. Neutral data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AREA_TOKENS, areaTokens, projectTokens } from '../src/workshop-cards.ts';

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
  it('keeps NERV purple wherever it is listed; the others take the other tokens in turn', () => {
    const colours = projectTokens([{ id: 'alpha' }, { id: 'nerv' }, { id: 'beta' }]);
    assert.equal(colours.get('nerv'), '--eva01');
    assert.deepEqual([colours.get('alpha'), colours.get('beta')], ['--eva00', '--eva02']);
    assert.equal(projectTokens([{ id: 'nerv' }]).get('nerv'), '--eva01');
  });
});
