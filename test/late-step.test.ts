// F-275-T02: what one late step moves: the same forecast run again with the step longer, the cards of its chain and the
// areas whose day moves, those that wait for it and those that only wait for their turn. Invented steps only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forecast, type ForecastSettings, type Speed } from '../src/forecast.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { lateCardNote, lateMax, lateStep } from '../src/late-step.ts';
import type { WorkshopArea } from '../src/workshop-areas.ts';
import { HOLDS_UP_WORDS } from '../web/src/holds-up-words.ts';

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
const run = (list: readonly WorkGraphNode[]) => forecast(list, one, speed, now);
const late = (nodes: WorkGraphNode[], id: string, extra: number) =>
  lateStep(nodes, AREAS, run(nodes), run, ref(id), extra);

// 8 h a day: A (4 h) ends at 12:00, F (4 h) at 16:00 and B (1 h, behind A) at 15:00... one hour is three on the clock.
const room = () => [
  step('A', 'garden', [], { placement: 1 }),
  step('F', 'garden', [], { placement: 3 }),
  step('B', 'door', ['A'], { agentHours: 1, placement: 2 }),
];

test('F-275-T02: while the step has room left, no date moves', () => {
  const l = late(room(), 'A', 2);
  assert.equal(l.extra, 2);
  assert.deepEqual([l.steps.size, l.areas.length], [0, 0]);
});

test('F-275-T02: no extra hours, nothing moves, whatever the step', () => {
  const l = late(room(), 'A', 0);
  assert.deepEqual([l.steps.size, l.areas.length], [0, 0]);
  assert.deepEqual(late(room(), 'gone', 5).areas, []);
});

test('F-275-T02: past the room, the date of the step, of what waits for it and of their areas moves', () => {
  // A ends at 15:00 and B at 18:00; 2 more hours end A at 21:00 and B at midnight, 3 more end A at midnight too.
  const nodes = [step('A', 'garden', [], { agentHours: 5 }), step('B', 'door', ['A'], { agentHours: 1 })];
  assert.deepEqual([...late(nodes, 'A', 2).steps.keys()], ['alpha:B']);
  const l = late(nodes, 'A', 3);
  assert.deepEqual([...l.steps.keys()].sort(), ['alpha:A', 'alpha:B']);
  assert.ok([...l.steps.values()].every((s) => s.days >= 1));
  assert.deepEqual(
    l.areas.map((a) => [a.ref, a.waits, a.days >= 1]),
    [
      ['alpha:garden', true, true],
      ['alpha:door', true, true],
    ],
  );
});

test('F-275-T02: a step in another project that waits for it moves too, named with its area', () => {
  const nodes = [step('A', 'garden', [], { agentHours: 5 }), step('beta:W', 'weather', ['A'], { agentHours: 1 })];
  const l = late(nodes, 'A', 3);
  assert.ok(l.steps.has('beta:W'));
  assert.deepEqual(l.areas.find((a) => a.ref === 'beta:weather')?.waits, true);
});

test('F-275-T02: an area outside the chain whose date moves is named apart: it waits for its turn, not for the step', () => {
  // One queue: E runs after A, and waits for nothing.
  const nodes = [
    step('A', 'garden', [], { placement: 1, agentHours: 5 }),
    step('E', 'door', [], { placement: 2, agentHours: 1 }),
  ];
  const l = late(nodes, 'A', 3);
  assert.equal(l.steps.has('alpha:E'), false, 'its card is not of the chain');
  assert.deepEqual(
    l.areas.map((a) => [a.ref, a.waits]),
    [
      ['alpha:garden', true],
      ['alpha:door', false],
    ],
  );
});

test('F-275-T02: an owner step takes more of the owner’s hours, and its session ends on a later day', () => {
  const owner: Partial<WorkGraphNode> = { lane: 'owner', ownerKind: 'procedure', ownerHours: 0.25, agentHours: null };
  // The session starts at 19:00: 4 h 15 min end at 23:15, 5 h 15 min the next day.
  const nodes = [step('A', 'garden', [], owner)];
  assert.equal(late(nodes, 'A', 4).steps.size, 0);
  assert.equal(late(nodes, 'A', 5).steps.get('alpha:A')?.days, 1);
});

test('F-275-T02: the forecast given is run again, and what it was is not changed', () => {
  const nodes = room();
  const before = JSON.stringify(nodes);
  late(nodes, 'A', 6);
  assert.equal(JSON.stringify(nodes), before);
});

test('F-275-T02: one run on a graph of 1,700 steps is measured, and stays well under the second a slider can wait', () => {
  const big = Array.from({ length: 1700 }, (_, i) =>
    step(`S${i}`, `area${i % 17}`, i >= 20 ? [`S${i - 20}`, `S${i - 7}`] : [], { agentHours: 1 + (i % 5) }),
  );
  const planned = run(big);
  const started = performance.now();
  const l = lateStep(big, AREAS, planned, run, 'alpha:S0', 6);
  const took = performance.now() - started;
  console.log(`F-275-T02: lateStep on 1,700 steps took ${Math.round(took)} ms`);
  assert.ok(l.steps.size > 0, 'the chain of the first step moves');
  assert.ok(took < 2000, `took ${took} ms`);
});

test('F-275-T02: the slider reaches twice the step’s hours, and a working day at least', () => {
  assert.deepEqual([lateMax(1), lateMax(null), lateMax(4), lateMax(10.2)], [8, 8, 8, 21]);
});

test('at 0 h, with a done or implemented step, or with an area without a date, no forecast runs or breaks', () => {
  const nodes = [
    step('D', 'garden', [], { state: 'done' }),
    step('I', 'garden', [], { status: 'implemented' }),
    step('A', 'door', ['D', 'I'], { agentHours: 5 }),
  ];
  const base = run(nodes);
  let calls = 0;
  const counted = (list: readonly WorkGraphNode[]) => {
    calls++;
    return run(list);
  };
  for (const [id, extra] of [
    ['alpha:A', 0],
    ['alpha:A', -2],
    ['alpha:A', Number.NaN],
    ['alpha:A', Number.POSITIVE_INFINITY],
    ['alpha:D', 5],
    ['alpha:I', 5],
  ] as const) {
    const l = lateStep(nodes, AREAS, base, counted, id, extra);
    assert.deepEqual([l.steps.size, l.areas.length], [0, 0], `${id} +${extra}h`);
  }
  assert.equal(calls, 0, 'no second forecast runs at 0 h, invalid extra, or when the step has no work left');

  // Garden and Weather have no open steps (null dates in areaForecast); only Door moves.
  const moved = lateStep(nodes, AREAS, base, run, 'alpha:A', 4);
  assert.deepEqual(
    moved.areas.map((a) => a.ref),
    ['alpha:door'],
  );
});

test('an area moved only because an unrelated step there waited for its turn has waits: false, also when unlisted', () => {
  // Garden has A (2 h) and independent F (5 h); unlisted Attic has independent U (1 h).
  // Planned on 1 queue (8 h/day): A ends 06:00 day 1, F ends 21:00 day 1 (Garden day 1), U ends 00:00 day 2 (Attic day 2).
  // With A +2 h (4 h): A ends 12:00 day 1 (still day 1!), F is pushed to 03:00 day 2, U stays on day 2 (06:00).
  const nodes = [
    step('A', 'garden', [], { placement: 1, agentHours: 2 }),
    step('F', 'garden', [], { placement: 2, agentHours: 5 }),
    step('U', 'attic', [], { placement: 3, agentHours: 1 }),
  ];
  const byTurn = late(nodes, 'A', 2);
  assert.equal(byTurn.steps.has('alpha:A'), false, 'A itself still lands on day 1');
  assert.deepEqual(
    byTurn.areas.map((a) => [a.ref, a.title, a.waits]),
    [['alpha:garden', 'Garden', false]],
    'Garden moved only because F waited for its turn on the queue',
  );

  // With A +8 h (10 h): A itself lands on day 2 (past Garden day 1), and unlisted Attic is pushed to day 3 for its turn.
  const byStep = late(nodes, 'A', 8);
  assert.equal(byStep.steps.has('alpha:A'), true);
  assert.deepEqual(
    byStep.areas.map((a) => [a.ref, a.title, a.waits]),
    [
      ['alpha:garden', 'Garden', true],
      ['alpha:attic', 'attic', false],
    ],
  );
});

test('an unestimated agent step with ownerHours: 0 stays on the agent queue when made longer', () => {
  const nodes = [
    step('A', 'garden', [], {
      placement: 1,
      agentHours: null,
      remainingHours: null,
      ownerHours: 0,
      estimateMissing: true,
    }),
    step('E', 'door', [], { placement: 2, agentHours: 6 }),
  ];
  // Planned: A is 0 h on the agent queue, E ends at 18:00 day 1. With A +3 h on the agent queue, E moves to day 2.
  const l = late(nodes, 'A', 3);
  assert.deepEqual(
    l.areas.map((a) => [a.ref, a.waits, a.atLeast]),
    [['alpha:door', false, true]],
  );
});

test('a step with null hours keeps atLeast in lateStep even when estimateMissing is false', () => {
  const nodes = [
    step('A', 'garden', [], { placement: 1, agentHours: null, remainingHours: null, estimateMissing: false }),
    step('B', 'door', ['A'], { placement: 2, agentHours: 6 }),
  ];
  // Planned: A is 0 h (atLeast), B ends 18:00 day 1 (atLeast). With A +3 h, B lands at 03:00 day 2 and stays atLeast.
  const l = late(nodes, 'A', 3);
  assert.equal(l.steps.get('alpha:B')?.atLeast, true);
  assert.deepEqual(
    l.areas.map((a) => [a.ref, a.waits, a.atLeast]),
    [['alpha:door', true, true]],
  );
});

test('card notes and slider words format dates through src/dates.ts and handle singular/plural in en and it', () => {
  const wordsEn = { ...HOLDS_UP_WORDS.en, wgAtLeast: 'at least' };
  const wordsIt = { ...HOLDS_UP_WORDS.it, wgAtLeast: 'almeno' };
  const jan8 = new Date(2030, 0, 8, 12, 0).getTime();
  const jan10 = new Date(2030, 0, 10, 12, 0).getTime();
  const nextYear = new Date(2031, 0, 2, 12, 0).getTime();

  assert.equal(
    lateCardNote({ end: jan8, endHigh: jan8, atLeast: false, days: 1 }, now, 'en', wordsEn),
    'Now 8 Jan, 1 day later',
  );
  assert.equal(
    lateCardNote({ end: jan8, endHigh: jan10, atLeast: false, days: 2 }, now, 'it', wordsIt),
    'Ora 8 gen – 10 gen, 2 giorni dopo',
  );
  assert.equal(
    lateCardNote({ end: nextYear, endHigh: nextYear, atLeast: true, days: 3 }, now, 'en', wordsEn),
    'Now at least 2 Jan 2031, 3 days later',
  );

  // Standalone lines start with a capital letter, and 1 vs many dates/areas have distinct English and Italian forms.
  assert.match(HOLDS_UP_WORDS.en.huLateReading, /^[A-Z]/);
  assert.match(HOLDS_UP_WORDS.it.huLateReading, /^[A-Z]/);
  assert.equal(HOLDS_UP_WORDS.en.huLateOne, 'With {h} h more work, this date moves:');
  assert.equal(HOLDS_UP_WORDS.it.huLateOne, 'Con {h} h di lavoro in più questa data si sposta:');
  assert.equal(HOLDS_UP_WORDS.en.huLateApartMany, 'Wait for their turn, not for this step:');
  assert.equal(HOLDS_UP_WORDS.it.huLateApartMany, 'Aspettano il loro turno, non questo passo:');
});
