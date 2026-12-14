// F-178-T10: an owner step's face and words as BACKLOG.md marks them (🧑‍🔧 to do, 🤔 to decide), and an area's open
// owner steps by kind. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownerFace, ownerKindCounts, ownerKindWord } from '../src/owner-kind.ts';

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
