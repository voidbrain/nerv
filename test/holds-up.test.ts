// F-275-T01: what a picked step holds up, in numbers: the open steps that wait for it, the areas among them with the
// date the Summary shows, and how many hours longer it can take before that date moves. Invented steps only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { areaForecast, forecast, isoDay, type ForecastSettings, type Speed } from '../src/forecast.ts';
import { holdsUp, lateRoom, longer, ROOM_LIMIT_HOURS, type Room } from '../src/holds-up.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import type { WorkshopArea } from '../src/workshop-areas.ts';

const now = new Date(2030, 0, 7, 0, 0).getTime();
const speed: Speed = { hoursPerDay: 8, medianRatio: 1, highRatio: 1, samples: 9 };
const one: ForecastSettings = { queues: 1, hoursPerDay: 8 };
const ref = (id: string) => (id.includes(':') ? id : 'alpha:' + id);

function step(id: string, area: string, needs: string[] = [], over: Partial<WorkGraphNode> = {}): WorkGraphNode {
  return {
    id: ref(id),
    repo: ref(id).split(':')[0]!,
    stepId: id,
    parent: null,
    kind: 'step',
    title: 'Step ' + id,
    lane: 'agent',
    area,
    areaRank: null,
    pinned: false,
    placement: null,
    ownerKind: null,
    remainingHours: null,
    agentHours: 4,
    ownerHours: null,
    estimate: 4,
    estimateMissing: false,
    actualHours: null,
    status: 'planned',
    state: 'available',
    notBefore: null,
    onCriticalPath: false,
    dependsOn: needs.map(ref),
    prs: [],
    ...over,
  } as unknown as WorkGraphNode;
}
const areaOf = (at: string, title: string): WorkshopArea => ({
  rank: 1,
  ref: at,
  repo: at.split(':')[0]!,
  id: at.split(':')[1]!,
  title,
  known: true,
  done: 0,
  implemented: 0,
  open: 0,
  hoursLeft: 0,
});
const AREAS = [areaOf('alpha:garden', 'Garden'), areaOf('alpha:door', 'Door'), areaOf('beta:weather', 'Weather')];
const answer = (nodes: WorkGraphNode[], id: string, settings = one) =>
  holdsUp(nodes, AREAS, forecast(nodes, settings, speed, now), ref(id));
function room(nodes: WorkGraphNode[], id: string, settings = one): Record<string, Room> {
  const run = (list: readonly WorkGraphNode[]) => forecast(list, settings, speed, now);
  const steps = lateRoom(
    nodes,
    run,
    ref(id),
    answer(nodes, id, settings)!.areas.map((a) => a.ref),
  );
  for (;;) {
    const r = steps.next();
    if (r.done) return Object.fromEntries(r.value);
  }
}

test('F-275-T01: counts every open step that waits for it, at any depth, and names their areas with the Summary’s date', () => {
  const nodes = [
    step('A', 'garden'),
    step('B', 'garden', ['A']),
    step('C', 'door', ['B']),
    step('beta:D', 'weather', ['C']),
    step('E', 'door'),
  ];
  const a = answer(nodes, 'A')!;
  assert.equal(a.waiting, 3);
  assert.deepEqual(a.areas.map((x) => [x.ref, x.title, x.rest]).sort(), [
    ['alpha:door', 'Door', 1],
    ['alpha:garden', 'Garden', 0],
    ['beta:weather', 'Weather', 0],
  ]);
  const summary = areaForecast(AREAS, forecast(nodes, one, speed, now));
  for (const x of a.areas) {
    const s = summary.find((y) => y.ref === x.ref)!;
    assert.deepEqual([x.end, x.endHigh, x.atLeast], [s.end, s.endHigh, s.atLeast], x.ref);
  }
  assert.deepEqual(
    a.areas.map((x) => x.endHigh),
    a.areas.map((x) => x.endHigh).sort((x, y) => x - y),
    'the first to close first',
  );
});

test('F-275-T01: nothing waits for it', () => {
  assert.deepEqual(answer([step('A', 'garden'), step('B', 'garden')], 'A'), { waiting: 0, areas: [] });
});

test('F-275-T01: the last open step of its own area closes it, though nothing waits for it', () => {
  const nodes = [step('A', 'garden'), step('B', 'garden', [], { state: 'done' }), step('C', 'door')];
  const a = answer(nodes, 'A')!;
  assert.equal(a.waiting, 0);
  assert.deepEqual(
    a.areas.map((x) => [x.ref, x.rest]),
    [['alpha:garden', 0]],
  );
});

test('F-275-T01: a cycle ends, and the step does not wait for itself', () => {
  const nodes = [step('A', 'garden', ['C']), step('B', 'door', ['A']), step('C', 'door', ['B'])];
  assert.equal(answer(nodes, 'A')!.waiting, 2);
  assert.ok(room(nodes, 'A')['alpha:door']);
});

test('F-275-T01: done and implemented steps are left out, and what waits behind one no longer waits', () => {
  const nodes = [
    step('A', 'garden'),
    step('F', 'garden'),
    step('B', 'door', ['A'], { state: 'done' }),
    step('C', 'door', ['A'], { status: 'implemented' }),
    step('D', 'door', ['C']),
    step('beta:E', 'weather', ['A']),
  ];
  const a = answer(nodes, 'A')!;
  assert.deepEqual([a.waiting, a.areas.map((x) => x.ref)], [1, ['beta:weather']]);
  assert.equal(answer(nodes, 'B'), null);
  assert.equal(answer(nodes, 'C'), null);
  assert.equal(answer(nodes, 'gone'), null);
});

test('F-275-T01: an area the list does not name goes by its id', () => {
  const nodes = [step('A', 'garden'), step('F', 'garden'), step('B', 'attic', ['A'])];
  assert.deepEqual(
    answer(nodes, 'A')!.areas.map((x) => x.title),
    ['attic'],
  );
});

test('F-275-T01: the room is the most whole hours the same forecast takes before the area ends on a later day', () => {
  // 8 h a day: one hour is three on the clock. A ends at 12:00, B at 15:00; 2 more end at 21:00, 3 more at midnight.
  const nodes = [
    step('A', 'garden', [], { placement: 1 }),
    step('F', 'garden', [], { placement: 3 }),
    step('B', 'door', ['A'], { agentHours: 1, placement: 2 }),
  ];
  assert.deepEqual(room(nodes, 'A'), { 'alpha:door': { hours: 2, limit: false } });
});

test('F-275-T01: the room comes from the forecast, not from the slack: the queue is shared', () => {
  // Door ends with E, which waits for nothing: the slack says there is room. On one queue E runs after A all the same.
  const nodes = [
    step('A', 'garden', [], { placement: 1, agentHours: 1, slack: 40 }),
    step('B', 'door', ['A'], { placement: 2, agentHours: 1 }),
    step('E', 'door', [], { placement: 3, agentHours: 5 }),
  ];
  assert.deepEqual(room(nodes, 'A')['alpha:door'], { hours: 0, limit: false });
  const two = room(nodes, 'A', { ...one, queues: 2 })['alpha:door']!;
  assert.ok('hours' in two && two.hours > 0, 'a queue of its own for E');
});

test('F-275-T01: past the limit it is "at least"', () => {
  const nodes = [
    step('A', 'garden', [], { placement: 1, agentHours: 1 }),
    step('B', 'door', ['A'], { placement: 3, agentHours: 1 }),
    step('E', 'door', [], { placement: 2, agentHours: 400 }),
  ];
  assert.deepEqual(room(nodes, 'A', { ...one, queues: 2 })['alpha:door'], { hours: ROOM_LIMIT_HOURS, limit: true });
});

test('F-275-T01: an owner step is made longer in the owner’s hours', () => {
  const owner: Partial<WorkGraphNode> = { lane: 'owner', ownerKind: 'procedure', ownerHours: 0.25, agentHours: null };
  // The session starts at 19:00: 4 h 15 min end at 23:15, 5 h 15 min the next day.
  const nodes = [step('A', 'garden', [], owner)];
  assert.deepEqual(room(nodes, 'A'), { 'alpha:garden': { hours: 4, limit: false } });
});

test('longer keeps an agent step on the agent lane even when ownerHours is 0 or set beside agentHours', () => {
  const unestimatedAgent = step('A', 'garden', [], {
    agentHours: null,
    remainingHours: null,
    ownerHours: 0,
    estimateMissing: true,
  });
  const grown = longer(unestimatedAgent, 3);
  assert.equal(grown.ownerHours, 0, 'never turns ownerHours: 0 into positive owner-only hours');
  assert.equal(grown.remainingHours, 3);
  const f = forecast([grown], one, speed, now);
  assert.equal(f.items[0]?.lane, 'agent');
  assert.equal(f.sessions.length, 0);

  const mixed = longer(step('B', 'garden', [], { agentHours: 4, ownerHours: 0.5 }), 2);
  assert.equal(mixed.ownerHours, 0.5);
  assert.equal(mixed.remainingHours, 6);
});

test('longer keeps missing-estimate status when hours are null even if estimateMissing was false', () => {
  const nullAgent = step('A', 'garden', [], { agentHours: null, remainingHours: null, estimateMissing: false });
  const grownAgent = longer(nullAgent, 3);
  assert.equal(grownAgent.estimateMissing, true);
  assert.equal(forecast([grownAgent], one, speed, now).items[0]?.atLeast, true);

  const nullOwner = step('O', 'garden', [], {
    lane: 'owner',
    ownerHours: null,
    remainingHours: null,
    agentHours: null,
    estimateMissing: false,
  });
  const grownOwner = longer(nullOwner, 2);
  assert.equal(grownOwner.estimateMissing, true);
  const f = forecast([grownOwner], one, speed, now);
  assert.equal(f.items[0]?.lane, 'owner');
  assert.equal(f.items[0]?.atLeast, true);
});

test('F-275-T01: with no estimate for the step itself, no room is promised, and its dates are "at least"', () => {
  const nodes = [
    step('A', 'garden', [], { agentHours: null, estimateMissing: true, placement: 1 }),
    step('B', 'door', ['A'], { agentHours: 1, placement: 2 }),
  ];
  assert.ok(answer(nodes, 'A')!.areas.every((a) => a.atLeast));
  assert.deepEqual(room(nodes, 'A')['alpha:door'], { missing: 'alpha:A' });
});

test('F-275-T01: a step without an estimate on the way to the area’s end: no room is promised, and it is named', () => {
  // Review of 2026-12-27: B counted as no work, and Door was promised 37 h; with B's real 12 h it is 25.
  const nodes = [
    step('A', 'garden', [], { placement: 1 }),
    step('beta:D', 'weather', ['A'], { placement: 2 }),
    step('B', 'garden', ['A'], { agentHours: null, estimateMissing: true, placement: 3 }),
    step('C', 'door', ['B'], { placement: 4 }),
  ];
  const r = room(nodes, 'A');
  assert.deepEqual([r['alpha:door'], r['alpha:garden']], [{ missing: 'alpha:B' }, { missing: 'alpha:B' }]);
  assert.ok('hours' in r['beta:weather']!, 'the area before it keeps its hours');
});

test('F-275-T01: a step without an estimate that only shares the queue leaves the room open too', () => {
  // Nothing links X to Door, but one queue runs X first, so its real hours move Door's end.
  const nodes = [
    step('X', 'garden', [], { agentHours: null, estimateMissing: true, placement: 1 }),
    step('A', 'garden', [], { placement: 2 }),
    step('B', 'door', ['A'], { placement: 3 }),
  ];
  assert.deepEqual(room(nodes, 'A')['alpha:door'], { missing: 'alpha:X' });
});

test('F-275-T01: every hour is tried: the first that moves the date counts, though a longer step would not move it', () => {
  const nodes = [step('A', 'garden'), step('B', 'door', ['A'])];
  const base = forecast(nodes, one, speed, now);
  // A made-up forecast that jumps: only 2 h longer (4 + 2) ends a day later.
  const jumpy = (list: readonly WorkGraphNode[]) => {
    const late = list.find((n) => n.id === 'alpha:A')!.remainingHours === 6 ? 24 * 3_600_000 : 0;
    return {
      ...base,
      items: base.items.map((i) => ({ ...i, workEnd: i.workEnd + late, workEndHigh: i.workEndHigh + late })),
    };
  };
  const steps = lateRoom(nodes, jumpy, 'alpha:A', ['alpha:door']);
  let r = steps.next();
  while (!r.done) r = steps.next();
  assert.deepEqual(r.value.get('alpha:door'), { hours: 1, limit: false });
  assert.equal(isoDay(now), '2030-01-07');
});
