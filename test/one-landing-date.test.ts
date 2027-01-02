// F-258-T10: a step has one landing date, its work and then the wait to land, wherever the pages say it; too few measured
// steps give no date at all; and what the date rests on counts each hour once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { backlogRows } from '../src/backlog-records.ts';
import { riverCardLands } from '../src/batch-landing.ts';
import { riverPool } from '../src/batch-river.ts';
import { daysGained, goalDaysGained } from '../src/fastest-order.ts';
import { baselineItems, planVersusActual } from '../src/forecast-baseline.ts';
import {
  areaForecast,
  forecast,
  forecastSettings,
  goalLanding,
  isoDay,
  landingReason,
  landsAt,
  measuredSpeed,
  startDays,
  type Forecast,
  type Speed,
} from '../src/forecast.ts';
import { forecastPlan } from '../src/forecast-plan.ts';
import { unlisted } from '../src/holds-up.ts';
import { lateStep } from '../src/late-step.ts';
import { QueueStore } from '../src/queue-store.ts';
import { localInstant, timelineBars, type TimelineOrder } from '../src/timeline-rows.ts';
import { newCount } from '../src/work-hours.ts';
import { selectionTotals } from '../src/workshop-selection.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { newCountText, noDateText } from '../web/src/measured-words.ts';

const HOUR = 3_600_000;
const now = new Date(2030, 0, 7, 9, 0).getTime();
const node = (id: string, over: Partial<WorkGraphNode> = {}) => {
  const repo = over.repo ?? 'alpha';
  return {
    id: `${repo}:${id}`,
    repo,
    stepId: id,
    title: `Step ${id}`,
    parent: 'F-001',
    kind: 'step',
    lane: 'agent',
    area: 'core',
    areaRank: 1,
    pinned: false,
    block: null,
    ownerKind: null,
    remainingHours: null,
    agentHours: 2,
    ownerHours: null,
    estimate: 2,
    estimateMissing: false,
    actualHours: null,
    status: 'planned',
    state: 'available',
    category: 'code',
    placement: 1,
    closedOn: null,
    implementedOn: null,
    notBefore: null,
    claim: null,
    prs: [],
    agentReady: true,
    onCriticalPath: false,
    dependsOn: [],
    unlocks: [],
    mustFollow: [],
    mustPrecede: [],
    ...over,
  } as unknown as WorkGraphNode;
};
const speed = (over: Partial<Speed> = {}): Speed => ({
  hoursPerDay: 24,
  medianRatio: 1,
  highRatio: 1,
  samples: 5,
  landingHours: 20,
  ...over,
});
const settings = { queues: 1, hoursPerDay: 24 };
const words = {
  steps: '',
  now: '',
  you: '',
  night: '',
  queue: '',
  youShort: 'you',
  nightShort: '',
  atLeast: 'at least',
  toVerify: '{n}',
  closed: '',
  closedAreas: '',
  critical: '',
};
const bars = (f: Forecast, nodes: WorkGraphNode[], order: TimelineOrder = 'solution') =>
  timelineBars({
    forecast: f,
    nodes,
    rows: 'step',
    order,
    running: new Set(),
    areaTokens: new Map(),
    words,
    areaTitle: (_, a) => a,
    icon: () => null,
    when: localInstant,
    day: (d) => d,
  });

test('F-258-T10: a step has one landing date everywhere: its work, then the wait to land', () => {
  const nodes = [node('F-001-T01')];
  const f = forecast(nodes, settings, speed(), now);
  const lands = now + 22 * HOUR;
  const ref = 'alpha:core';
  const [bar] = bars(f, nodes);
  const pool = riverPool(nodes, [], f.items, now, []);
  const record = { id: 'alpha:F-001', repo: 'alpha', recordId: 'F-001', status: 'Open', steps: 1, stepsDone: 0 };
  assert.deepEqual(
    {
      last: f.last,
      goal: goalLanding(f, { openSteps: ['alpha:F-001-T01'] }),
      area: areaForecast([unlisted(ref)], f)[0]!.end,
      record: backlogRows([record] as never, nodes, f, 'alpha')[0]!.endHigh,
      picked: selectionTotals(nodes, ['alpha:F-001-T01'], f.items).finish,
      milestone: pool.milestones[0]!.at,
      card: riverCardLands(undefined, f.items[0], 0),
      running: riverCardLands({ end: now + 2 * HOUR }, f.items[0], 20),
    },
    {
      last: lands,
      goal: lands,
      area: lands,
      record: lands,
      picked: lands,
      milestone: lands,
      card: lands,
      running: lands,
    },
  );
  assert.equal(bar!.end, localInstant(lands));
  assert.match(bar!.detail, new RegExp(`→ ${localInstant(lands)} `));
  assert.equal(baselineItems(f, nodes, null)[0]!.end, isoDay(lands));
});

test('F-258-T10: a step that lands on its forecast day is not late against the plan saved then', () => {
  const nodes = [node('F-001-T01')];
  const f = forecast(nodes, settings, speed(), now);
  const items = baselineItems(f, nodes, null);
  const landed = [node('F-001-T01', { state: 'done', closedOn: isoDay(landsAt(f.items[0]!)) })];
  const plan = { id: 1, saved: '', reason: 'manual' as const, count: 1, items };
  assert.equal(planVersusActual(plan, landed).steps[0]!.driftDays, 0);
});

test('F-258-T10: what closes next, and the days gained or lost, go by the landing', () => {
  const nodes = [node('F-001-T01'), node('F-001-T01', { repo: 'beta', placement: 2 })];
  const waits = speed({ landingRepos: { alpha: 48, beta: 0 } });
  const f = forecast(nodes, settings, waits, now);
  assert.deepEqual(
    bars(f, nodes, 'closes').map((b) => b.id),
    ['beta:F-001-T01', 'alpha:F-001-T01'],
  );
  const sooner = forecast(nodes, settings, speed({ landingRepos: { alpha: 24, beta: 0 } }), now);
  assert.equal(goalDaysGained(nodes, { kind: 'all' }, f, sooner), 1);
  assert.equal(daysGained(f, sooner).find((g) => g.area === 'alpha:core')!.before, isoDay(now + 50 * HOUR));
});

test('F-258-T10: a late step says the day it lands', () => {
  const nodes = [node('F-001-T01')];
  const run = (n: readonly WorkGraphNode[]) => forecast(n, settings, speed(), now);
  const late = lateStep(nodes, [], run(nodes), run, 'alpha:F-001-T01', 24).steps.get('alpha:F-001-T01')!;
  assert.equal(late.end, now + 46 * HOUR);
  assert.equal(late.endHigh, now + 46 * HOUR);
});

/** Where a source reads the end of the work, which is not a landing. */
const workEnds = (source: string) => source.split('\n').filter((l) => /\.workEnd(High)?\b/.test(l));
test('F-258-T10: only the forecast reads when the work ends; every other reader asks when it lands', () => {
  const files = ['src', 'web/src'].flatMap((d) =>
    readdirSync(new URL(`../${d}`, import.meta.url), { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts'))
      .map((f) => `${d}/${f}`),
  );
  const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  assert.deepEqual(
    files.filter((f) => f !== 'src/forecast.ts' && workEnds(read(f)).length),
    [],
  );
  assert.equal(workEnds('const lands = when(i.workEnd);').length, 1, 'a new one is found');
  // Its name says it: a reader that asks an item for `end` does not compile.
  const item = forecast([node('F-001-T01')], settings, speed(), now).items[0]!;
  assert.ok(!('end' in item) && !('endHigh' in item));
});

test('F-258-T10: what sets the last landing is the same with and without a wait to land', () => {
  const chain = [
    node('F-001-T01'),
    node('F-001-T02', { dependsOn: ['alpha:F-001-T01'], placement: 2 }),
    node('F-001-T03', { dependsOn: ['alpha:F-001-T02'], placement: 3 }),
  ];
  const mine = [
    node('F-001-T01', { ownerKind: 'do', lane: 'owner', ownerHours: 0.5, agentHours: null }),
    ...chain.slice(1),
  ];
  for (const landingHours of [0, 0.2, 20]) {
    const r = landingReason(chain, settings, speed({ landingHours }), now)!;
    assert.deepEqual(r.kind === 'chain' && [r.chain.length, r.hours], [3, 6], `wait ${landingHours}`);
    assert.equal(landingReason(mine, settings, speed({ landingHours }), now)!.kind, 'sessions', `wait ${landingHours}`);
  }
});

const measured = (n: number, over: Partial<WorkGraphNode> = {}) =>
  Array.from({ length: n }, (_, i) =>
    node(`B-001-T${i}`, {
      state: 'done',
      status: 'closed',
      agentReady: null,
      agentHours: 0,
      remainingHours: 0,
      estimate: 0,
      firstHours: 2,
      actualHours: 0.5,
      closedOn: new Date(now - 24 * HOUR).toISOString(),
      ...over,
    }),
  );
test('F-258-T10: an implemented step counts for the speed as a closed one: its estimate at what such steps took', () => {
  const more = (over: Partial<WorkGraphNode>) =>
    Array.from({ length: 23 }, (_, i) =>
      node(`B-002-T${i}`, {
        state: 'done',
        firstHours: 2,
        remainingHours: 0,
        implementedOn: new Date(now - 24 * HOUR).toISOString(),
        ...over,
      }),
    );
  const perDay = (over: Partial<WorkGraphNode>) => measuredSpeed([...measured(5), ...more(over)], now).hoursPerDay;
  assert.equal(perDay({ status: 'closed', agentHours: 0 }), 1);
  assert.equal(perDay({ status: 'implemented', agentHours: 2 }), 1);
  assert.equal(perDay({ status: 'implemented', agentHours: 0.5, hoursFrom: 'samples' }), 1, 'not corrected twice');
});

test('F-258-T10: a speed that rounds to nothing is not a measured one', () => {
  const s = measuredSpeed(measured(1, { actualHours: 0.1 }), now, 1);
  assert.deepEqual([s.hoursPerDay, s.measuredTotal], [null, null]);
  assert.ok(forecastSettings(s, {}).hoursPerDay > 1);
});

test('F-258-T10: with fewer than five measured steps there is no date, and it is said', () => {
  const nodes = [node('F-001-T01')];
  const few = forecast(nodes, settings, speed({ samples: 3 }), now);
  assert.equal(few.tooFew, 3);
  assert.equal(forecast(nodes, settings, speed(), now).tooFew, undefined);
  assert.equal(noDateText(few, 'en'), 'not enough finished steps yet for a date: 3 of 5');
  assert.equal(noDateText(few, 'it'), 'non ci sono ancora abbastanza passi finiti per una data: 3 su 5');
  assert.equal(noDateText(forecast(nodes, settings, speed(), now), 'en'), '');
  assert.deepEqual(bars(few, nodes), []);
  const record = { id: 'alpha:F-001', repo: 'alpha', recordId: 'F-001', status: 'Open', steps: 1, stepsDone: 0 };
  assert.equal(backlogRows([record] as never, nodes, few, 'alpha')[0]!.endHigh, null);
});

test('F-258-T13: a start day follows the landing dates: none with four measured steps, shown with five', () => {
  const nodes = [node('F-001-T01'), node('F-001-T02')];
  const four = forecast(nodes, settings, speed({ samples: 4 }), now);
  const five = forecast(nodes, settings, speed({ samples: 5 }), now);
  assert.equal(startDays(four).size, 0);
  assert.deepEqual(
    [...startDays(five)].map(([id]) => id),
    five.items.map((i) => i.id),
  );
  assert.equal(startDays(five).size, 2);
  assert.equal(startDays(five).get(five.items[0]!.id), five.items[0]!.start);
});

const anew = (over: Partial<WorkGraphNode> = {}) =>
  ({
    remainingHours: 0.1,
    agentHours: 0.1,
    hoursFrom: 'samples',
    hoursRecount: { on: '2030-01-01', before: 3 },
    ...over,
  }) as const;
test('F-258-T10: the new counting compares only open work of agents that had hours before, and says what had none', () => {
  const open = node('F-001-T01', anew());
  const finished = [1, 2, 3].map((i) => node(`F-002-T0${i}`, anew({ status: 'implemented', remainingHours: 0 })));
  const mine = node('F-003-T01', { ownerKind: 'do', lane: 'owner', ownerHours: 5, agentHours: null });
  const none = [
    node('F-004-T01', anew({ hoursRecount: { on: '2030-01-01', before: null } })),
    node('F-004-T02', { agentHours: null, estimateMissing: true }),
  ];
  assert.deepEqual(newCount([open, ...finished, mine]), { on: '2030-01-01', now: 0.1, before: 3, none: 0 });
  assert.deepEqual(newCount([open, ...none]), { on: '2030-01-01', now: 0.1, before: 3, none: 2 });
  assert.equal(newCount(finished), null, 'finished work alone says nothing');
});

test('F-258-T10: the sentence keeps small figures, counts steps without hours and knows of a filter', () => {
  const c = { on: '2030-01-01', now: 0.1, before: 3, none: 2 };
  assert.match(newCountText(c, 'en'), /open today is 0\.1 h; .* 3 h.* 2 open steps had no hours before/);
  assert.match(newCountText(c, 'it'), /aperto oggi è 0\.1 h; .* 3 h.* 2 passi aperti prima non avevano ore/);
  assert.match(newCountText({ ...c, now: 0.05, none: 1 }, 'en'), /0\.05 h.* 1 open step had no hours before/);
  assert.match(newCountText({ ...c, none: 1 }, 'it'), /Un passo aperto prima non aveva ore/);
  assert.doesNotMatch(newCountText({ ...c, none: 0 }, 'en'), /no hours/);
  assert.match(newCountText(c, 'en', true), /open work shown here is 0\.1 h/);
  assert.doesNotMatch(newCountText(c, 'en', true), /today/);
  assert.match(newCountText(c, 'it', true), /lavoro aperto mostrato qui è 0\.1 h/);
  const only = { ...c, now: 0, before: 0 };
  assert.doesNotMatch(newCountText(only, 'en'), /0 h/, 'nothing to compare');
});

test('F-258-T10: a queue freezes the same batch whatever closed steps really took', () => {
  const open = Array.from({ length: 12 }, (_, i) =>
    node(`F-005-T${String(i + 1).padStart(2, '0')}`, { placement: i + 1, agentHours: 2, remainingHours: 2 }),
  );
  const batch = (closed: WorkGraphNode[]) =>
    new QueueStore(new DatabaseSync(':memory:'))
      .next(1, [...open, ...closed], new Date(now))
      .batch!.steps.map((s) => s.step);
  const plain = batch([]);
  assert.ok(plain.length > 1 && plain.length < open.length, 'the hours cap it');
  assert.deepEqual(batch(measured(6, { actualHours: 0.1 })), plain);
  assert.deepEqual(batch(measured(6, { actualHours: 9 })), plain);
});

test('F-258-T10: the speed is measured on every step read, whatever the page shows, and unread steps are not counted as none', () => {
  const shown = [node('F-001-T01')];
  const sources = { saved: {}, queuesRan: 1, usage: [], jobs: [] };
  const whole = forecastPlan(shown, { ...sources, measured: { nodes: [...shown, ...measured(5)] } }, now);
  assert.equal(whole.speed.samples, 5, 'a filter hides them, and they still count');
  const say = (unread: 'reading' | 'failed', nodes = shown) => {
    const { speed: s, settings: set } = forecastPlan(shown, { ...sources, measured: { nodes, unread } }, now);
    return (['en', 'it'] as const).map((l) => noDateText(forecast(shown, set, s, now), l));
  };
  assert.deepEqual(say('reading'), [
    'no date yet: the finished steps are still being read',
    'ancora nessuna data: i passi finiti si stanno ancora leggendo',
  ]);
  assert.deepEqual(say('failed'), [
    'no date: the finished steps could not be read',
    'nessuna data: i passi finiti non si sono potuti leggere',
  ]);
  assert.deepEqual(say('failed', [...shown, ...measured(5)]), ['', '']);
});
