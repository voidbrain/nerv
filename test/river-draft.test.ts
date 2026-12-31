// F-185-T61: a queue whose jobs are used up shows the steps a Save would start, as a draft beside the plan. Invented steps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { riverPlan } from '../src/batch-river.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { draftBands, draftsOffered } from '../src/river-draft.ts';

const id = (n: number) => `alpha:F-001-T${String(n).padStart(2, '0')}`;
const nodes = Array.from({ length: 24 }, (_, i) => ({
  id: id(i + 1),
  repo: 'alpha',
  stepId: id(i + 1).slice(6),
  kind: 'step',
  parent: 'F-001',
  title: `Invented step ${i + 1}`,
  area: 'misc',
  block: null,
  ownerKind: null,
  remainingHours: null,
  agentHours: 1,
  status: 'planned',
  state: 'available',
  placement: i + 1,
  prs: [],
  dependsOn: [],
})) as unknown as WorkGraphNode[];
const kept = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ step: id(from + i), state: 'open', note: null }));

type Options = Parameters<typeof riverPlan>[1];
const drawn = (options: Options) => {
  const plan = riverPlan(nodes, options);
  return { plan, drafts: draftBands(nodes, options, plan) };
};
const ids = (steps: readonly { id: string }[] | undefined) => (steps ?? []).map((s) => s.id);

test('F-185-T61: with no job left and no batch, the next batch is a draft: no time, no hours, nothing in the plan', () => {
  const { plan, drafts } = drawn({ queues: 1, limits: new Map([[1, 0]]) });
  assert.deepEqual(plan, [], 'the plan holds no work of it');
  assert.equal(drafts.length, 1);
  const [b] = drafts;
  assert.deepEqual(ids(b!.draft), ids(riverPlan(nodes, { queues: 1 })[0]!.steps), 'what a Save would freeze');
  assert.deepEqual([b!.steps, b!.hoursLeft, b!.start, b!.zone], [[], 0, null, 'queued']);
});

test('F-185-T61: the open steps it still holds come first, in its order', () => {
  const current = new Map([[1, kept(5, 7)]]);
  assert.deepEqual(ids(drawn({ queues: 1, limits: new Map([[1, 0]]), current }).drafts[0]!.draft), [
    id(5),
    id(6),
    id(7),
  ]);
});

test('F-185-T61: two such queues draft different steps, and none that another queue has in its batch now', () => {
  const limits = new Map([
    [1, 0],
    [2, 0],
  ]);
  const { plan, drafts } = drawn({ queues: 3, limits });
  const all = drafts.flatMap((b) => ids(b.draft));
  assert.deepEqual(
    drafts.map((b) => b.queue),
    [1, 2],
  );
  assert.equal(new Set(all).size, all.length);
  const now = ids(plan.find((b) => b.queue === 3 && b.round === 1)!.steps);
  assert.ok(now.length);
  assert.deepEqual(
    all.filter((s) => now.includes(s)),
    [],
  );
});

test('F-185-T61: a queue without end, a paused one, a stopped one and one above the number have no draft', () => {
  assert.deepEqual(drawn({ queues: 1 }).drafts, []);
  const limits = new Map([[1, 0]]);
  for (const control of ['paused', 'stopped'] as const)
    assert.deepEqual(drawn({ queues: 1, limits, controls: [{ queue: 1, control }] as never }).drafts, [], control);
  assert.deepEqual(drawn({ queues: 1, limits: new Map([[2, 0]]) }).drafts, []);
  const current = new Map([[1, kept(1, 4)]]);
  const paused = {
    queues: 1,
    limits: new Map([[1, 2]]),
    current,
    controls: [{ queue: 1, control: 'paused' }] as never,
  };
  assert.deepEqual(drawn(paused).plan[0]!.draft, [], 'also with jobs left');
});

test('F-185-T61: a step stands in one draft only, also when two queues hold it past their jobs', () => {
  const limits = new Map([
    [1, 1],
    [2, 1],
  ]);
  const current = new Map([
    [1, kept(1, 4)],
    [2, kept(2, 5)],
  ]);
  const all = drawn({ queues: 2, limits, current }).drafts.flatMap((b) => ids(b.draft));
  assert.ok(all.length);
  assert.equal(new Set(all).size, all.length);
});

test('F-185-T61: only the queues whose Save is offered keep a draft; none for a queue with jobs left', () => {
  const { drafts } = drawn({ queues: 2, limits: new Map([[1, 1]]), current: new Map([[1, kept(1, 4)]]) });
  const line = (queue: number) => [{ save: [{ queue }] }];
  assert.deepEqual(
    draftsOffered(drafts, line(1)).map((b) => b.queue),
    [1],
  );
  assert.deepEqual(draftsOffered(drafts, line(2)), []);
  assert.deepEqual(draftsOffered(drafts, []), []);
});

test('F-185-T61: with jobs left, the steps past them are a draft of their own, not more of the batch that runs', () => {
  const { plan, drafts } = drawn({ queues: 1, limits: new Map([[1, 1]]), current: new Map([[1, kept(1, 4)]]) });
  assert.deepEqual(ids(plan[0]!.steps), [id(1)]);
  assert.deepEqual(
    drafts.map((b) => [b.id, b.number, ids(b.draft), b.stopsAfter]),
    [['q1-draft', plan[0]!.number + 1, [id(2), id(3), id(4)], null]],
  );
});
