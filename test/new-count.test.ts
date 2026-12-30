// F-258-T10: new hours are a new way of counting, not work done: a batch keeps its number of jobs, and the page says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newCount, workHours } from '../src/work-hours.ts';
import { freezeBatch, skipMark } from '../src/queues.ts';
import { readWorkGraphAnswer, type WorkGraphNode } from '../src/live-index.ts';
import { newCountText } from '../web/src/measured-words.ts';

const node = (n: number, over: Partial<WorkGraphNode> = {}) =>
  ({
    id: `alpha:F-001-T0${n}`,
    repo: 'alpha',
    stepId: `F-001-T0${n}`,
    parent: 'F-001',
    kind: 'step',
    lane: 'agent',
    area: 'misc',
    ownerKind: null,
    remainingHours: 2,
    agentHours: 2,
    ownerHours: null,
    status: 'planned',
    state: 'available',
    placement: n,
    dependsOn: [],
    agentReady: true,
    ...over,
  }) as unknown as WorkGraphNode;
const eight = [1, 2, 3, 4, 5, 6, 7, 8];
const anew = (on = '2030-01-07', before: number | null = 2) =>
  ({ remainingHours: 0.05, agentHours: 0.05, hoursFrom: 'samples', hoursRecount: { on, before } }) as const;

test('F-258-T10: a batch keeps its number of jobs when the hours of its steps fall', () => {
  const size = (nodes: WorkGraphNode[], hours: number) => freezeBatch(nodes, { taken: new Set(), hours }).length;
  const before = eight.map((n) => node(n));
  const after = eight.map((n) => node(n, anew()));
  assert.deepEqual([size(before, 6), size(after, 6)], [3, 3]);
  // A queue whose reports say minutes: one job a batch, and it stays one.
  assert.deepEqual([size(before, 0.3), size(after, 0.3)], [1, 1]);
  // A step that had no hours counts as one hour, before and after.
  const none = eight.map((n) => node(n, { remainingHours: null, agentHours: null }));
  const then = eight.map((n) => node(n, anew('2030-01-07', null)));
  assert.deepEqual([size(none, 6), size(then, 6)], [6, 6]);
});

test('F-258-T10: a step a queue set aside stays aside when only its hours are counted anew', () => {
  const by = new Map<string, WorkGraphNode>();
  const was = node(1, { estimate: 2 });
  assert.equal(skipMark(node(1, { ...anew(), estimate: 0.05 }), by), skipMark(was, by));
  assert.notEqual(skipMark(node(1, { ...anew(), estimate: 0.05, title: 'Another' }), by), skipMark(was, by));
  assert.notEqual(skipMark(node(1, { estimate: 1, agentHours: 1, remainingHours: 1 }), by), skipMark(was, by));
});

test('F-258-T10: the queues weigh a step by its planned hours, never by the measured ratio', () => {
  const source = readFileSync(new URL('../src/queue-store.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /medianRatio|ratio,/);
});

test('F-258-T10: the least an agent step counts is three minutes', () => {
  assert.equal(workHours(node(1), 0.001), 0.05);
});

test('F-258-T10: the hours left say since when they are counted anew, and what they were', () => {
  const nodes = [
    node(1),
    node(2, anew('2030-01-14')),
    node(3, anew('2030-01-07', 4)),
    node(4, { ...anew(), state: 'done' }),
  ];
  assert.deepEqual(newCount(nodes), { on: '2030-01-07', now: 2.1, before: 8 });
  const owners = node(9, { ownerKind: 'decision', ownerHours: 5, agentHours: 0, remainingHours: 5 });
  assert.deepEqual(newCount([...nodes, owners]), newCount(nodes), 'the owner’s own hours are not the agents’');
  assert.equal(newCount([node(1)]), null, 'nothing to say while no step is counted anew');
});

test('F-258-T10: it is said in plain words, in both languages', () => {
  const c = { on: '2030-01-07', now: 452.1, before: 1180 };
  assert.match(newCountText(c, 'en'), /Since .*7.*real working time.* 452 h.* 1180 h.*not finished work/);
  assert.match(newCountText(c, 'it'), /Dal .*7.*lavoro reale.* 452 h.* 1180 h.*non è lavoro finito/);
});

test('F-258-T10: the page reads it from the live index, and nothing it cannot use', () => {
  const read = (hoursRecount: unknown) =>
    readWorkGraphAnswer({ version: 1, nodes: [{ ...node(1), hoursRecount }], edges: [] }).nodes[0]?.hoursRecount;
  assert.deepEqual(read({ on: '2030-01-07', before: 2 }), { on: '2030-01-07', before: 2 });
  assert.deepEqual(read({ on: '2030-01-07', before: null }), { on: '2030-01-07', before: null });
  for (const bad of [null, undefined, 'x', { on: 'soon', before: 2 }, { before: 2 }])
    assert.equal(read(bad), undefined);
});
