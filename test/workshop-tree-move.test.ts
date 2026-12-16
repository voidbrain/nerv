// F-197-T02: the Tree's area and record rows move through the positions draft: a record's open steps as one block
// inside their area, an area past its neighbour in the solution's area order, and the views' order following an area
// order draft at once. Neutral invented data.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import {
  areaOrderAfterMove,
  orderAfterAreaOrder,
  positionsAfterDrop,
  positionsAfterRecordMove,
  type Positions,
} from '../src/workshop-positions.ts';

const node = (id: string, area: string, state = 'available') => ({
  id,
  repo: 'alpha',
  area,
  state,
  parent: id.slice(6, 11),
});
const nodes = [
  node('alpha:F-001-T01', 'core'),
  node('alpha:F-001-T02', 'core'),
  node('alpha:F-003-T01', 'core'),
  node('alpha:F-003-T02', 'core', 'done'),
  node('alpha:F-004-T01', 'core'),
  node('alpha:F-002-T01', 'docs'),
];

it("moves a record's open steps as one block past the next record, each block in its order", () => {
  const positions: Positions = { now: [], areas: { 'alpha:core': ['alpha:F-001-T02', 'alpha:F-003-T01'] } };
  assert.deepEqual(positionsAfterRecordMove(positions, nodes, 'alpha:core', 'F-001', 1)?.areas['alpha:core'], [
    'alpha:F-003-T01',
    'alpha:F-001-T02',
    'alpha:F-001-T01',
    'alpha:F-004-T01',
  ]);
  assert.deepEqual(positionsAfterRecordMove(positions, nodes, 'alpha:core', 'F-004', -1)?.areas['alpha:core'], [
    'alpha:F-001-T02',
    'alpha:F-001-T01',
    'alpha:F-004-T01',
    'alpha:F-003-T01',
  ]);
});

it('a record at either end, or with no open step in the area, does not move; a pinned step stays in Now', () => {
  const positions: Positions = { now: ['alpha:F-004-T01'], areas: {} };
  assert.equal(positionsAfterRecordMove(positions, nodes, 'alpha:core', 'F-001', -1), null);
  assert.equal(positionsAfterRecordMove(positions, nodes, 'alpha:core', 'F-003', 1), null);
  assert.equal(positionsAfterRecordMove(positions, nodes, 'alpha:core', 'F-004', -1), null);
  assert.deepEqual(positionsAfterRecordMove(positions, nodes, 'alpha:core', 'F-003', -1), {
    now: ['alpha:F-004-T01'],
    areas: { 'alpha:core': ['alpha:F-003-T01', 'alpha:F-001-T01', 'alpha:F-001-T02'] },
  });
});

it("an area moves just before or after its neighbour in the solution's area order; an unlisted one is added", () => {
  const order = ['alpha:core', 'beta:core', 'alpha:docs'];
  assert.deepEqual(areaOrderAfterMove(order, 'alpha:docs', 'alpha:core', -1), [
    'alpha:docs',
    'alpha:core',
    'beta:core',
  ]);
  assert.deepEqual(areaOrderAfterMove(order, 'alpha:core', 'alpha:docs', 1), ['beta:core', 'alpha:docs', 'alpha:core']);
  assert.deepEqual(areaOrderAfterMove(['alpha:core'], 'alpha:core', 'alpha:docs', 1), ['alpha:docs', 'alpha:core']);
});

it("the views' order follows an area order draft: Now first, then area by area, each area's steps in their order", () => {
  const order = ['alpha:F-004-T01', 'alpha:F-001-T01', 'alpha:F-002-T01', 'alpha:F-001-T02'];
  const positions: Positions = { now: ['alpha:F-004-T01'], areas: {} };
  assert.deepEqual(orderAfterAreaOrder(order, nodes, positions, ['alpha:docs', 'alpha:core']), [
    'alpha:F-004-T01',
    'alpha:F-002-T01',
    'alpha:F-001-T01',
    'alpha:F-001-T02',
  ]);
});

it('a dropped record or step takes the place of the row it is dropped on; across lists it does not move', () => {
  const positions: Positions = { now: [], areas: {} };
  assert.deepEqual(
    positionsAfterDrop(positions, nodes, { kind: 'record', areaRef: 'alpha:core', record: 'F-004', target: 'F-001' })
      ?.areas['alpha:core'],
    ['alpha:F-004-T01', 'alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-003-T01'],
  );
  assert.deepEqual(
    positionsAfterDrop(positions, nodes, { kind: 'step', id: 'alpha:F-001-T01', target: 'alpha:F-003-T01' })?.areas[
      'alpha:core'
    ],
    ['alpha:F-001-T02', 'alpha:F-003-T01', 'alpha:F-001-T01', 'alpha:F-004-T01'],
  );
  assert.equal(
    positionsAfterDrop(positions, nodes, { kind: 'step', id: 'alpha:F-001-T01', target: 'alpha:F-002-T01' }),
    null,
  );
  assert.equal(
    positionsAfterDrop(positions, nodes, { kind: 'record', areaRef: 'alpha:core', record: 'F-001', target: 'F-001' }),
    null,
  );
});
