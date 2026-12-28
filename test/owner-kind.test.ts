// F-178-T10: an owner step's face and words as BACKLOG.md marks them (🧑‍🔧 to do, 🤔 to decide), and an area's open
// owner steps by kind. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownerFace, ownerKindCounts, ownerKindWord, ownerLegend, ownerMarks } from '../src/owner-kind.ts';

const words = { ownerTodo: 'to do', ownerDecide: 'to decide', liBoth: 'Do and decide' };

test('F-178-T10: a procedure is 🧑‍🔧 to do, a decision 🤔 to decide, a step with no kind 🧑 with its own words', () => {
  assert.equal(ownerFace('procedure'), '🧑‍🔧');
  assert.equal(ownerFace('decision'), '🤔');
  assert.equal(ownerFace(null), '🧑');
  assert.equal(ownerFace('check'), '🧑');
  assert.equal(ownerKindWord('procedure', words), 'to do');
  assert.equal(ownerKindWord('decision', words), 'to decide');
  assert.equal(ownerKindWord('both', words), 'Do and decide');
  assert.equal(ownerKindWord('check', words), null);
  assert.equal(ownerKindWord(null, words), null);
});

test("F-178-T10: an area's open owner steps by kind; done, to verify, other areas and agent steps are left out", () => {
  const step = (ownerKind: string | null, extra = {}) => ({
    repo: 'alpha',
    area: 'docs',
    state: 'available',
    status: 'planned',
    ownerKind,
    ...extra,
  });
  const nodes = [
    step('procedure'),
    step('procedure', { state: 'locked' }),
    step('decision'),
    step('both'),
    step(null),
    step('decision', { state: 'done' }),
    step('procedure', { status: 'implemented' }),
    step('decision', { area: 'core' }),
  ];
  assert.deepEqual(ownerKindCounts(nodes, 'alpha:docs'), { todo: 3, decide: 2 });
  assert.deepEqual(ownerKindCounts(nodes, 'alpha:core'), { todo: 0, decide: 1 });
  assert.deepEqual(ownerKindCounts(nodes, 'beta:docs'), { todo: 0, decide: 0 });
});

test('F-166-T41: what waits on the owner is a mark for each kind with its number and name, and the legend has the words of the marks shown', () => {
  const t = { ...words, smAreaWaits: 'waits on you:', smAreaOwner: 'waits on your session' };
  const step = (area: string, ownerKind: string | null) => ({ repo: 'alpha', area, state: 'available', ownerKind });
  const nodes = [step('docs', 'procedure'), step('docs', 'procedure'), step('docs', 'decision'), step('web', null)];
  const docs = ownerMarks(nodes, ['alpha:docs'], t);
  assert.deepEqual(docs, [
    { glyph: '🧑‍🔧 2', name: 'waits on you: 2 to do' },
    { glyph: '🤔 1', name: 'waits on you: 1 to decide' },
  ]);
  const web = ownerMarks(nodes, ['alpha:web'], t);
  assert.deepEqual(web, [{ glyph: '🧑', name: 'waits on your session' }]);
  assert.equal(ownerLegend(docs, t), '🧑‍🔧 waits on you: to do · 🤔 waits on you: to decide');
  assert.equal(ownerLegend(web, t), '🧑 waits on your session');
  assert.equal(ownerLegend([], t), '');
});
