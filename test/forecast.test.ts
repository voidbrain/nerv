// F-170-T02: the forecast behind the Workshop's Timeline (docs/decisions/forecast.md, model B). Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  areaForecast,
  areasToShow,
  macroAreaForecast,
  sortAreaGroups,
  ASSUMED_HOURS_PER_DAY,
  forecast,
  forecastBasis,
  forecastSettings,
  goalLanding,
  isoDay,
  measuredSpeed,
  openPrWork,
  ownerSessions,
  SESSION_HOUR,
  sureToStart,
  allowanceText,
  type AreaForecast,
} from '../src/forecast.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = new Date(2030, 0, 7, 9, 0).getTime();

const node = (id: string, over: Partial<WorkGraphNode> = {}): WorkGraphNode => ({
  id: 'alpha:' + id,
  repo: 'alpha',
  stepId: id,
  parent: null,
  kind: 'step',
  title: 'Step ' + id,
  lane: 'agent',
  runner: null,
  areas: [],
  area: 'misc',
  areaRank: null,
  pinned: false,
  block: null,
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
  source: { repo: 'alpha', file: null, commit: null, url: null },
  slack: null,
  earliestStart: null,
  earliestStartAtLeast: false,
  implementedOn: null,
  closedOn: null,
  notBefore: null,
  prs: [],
  category: null,
  agentReady: null,
  claim: null,
  onCriticalPath: false,
  dependsOn: [],
  unlocks: [],
  mustFollow: [],
  mustPrecede: [],
  ...over,
});

const flat = { hoursPerDay: null, medianRatio: 1, highRatio: 1.5, samples: 0 };
// F-164-T37, F-170-T23: when each open step can start, from the forecast the Timeline draws (as the cards read it).
const startTimes = (...args: Parameters<typeof forecast>) =>
  new Map(forecast(...args).items.map((i) => [i.id, i.start]));

test('F-170-T02: steps follow the committed order; one queue runs them one after the other at its daily hours', () => {
  const nodes = [node('B', { placement: 2 }), node('A', { placement: 1 }), node('D', { state: 'done', placement: 0 })];
  const f = forecast(nodes, { queues: 1, hoursPerDay: 8 }, flat, now);
  assert.deepEqual(
    f.items.map((i) => i.id),
    ['alpha:A', 'alpha:B'],
    'done steps are left out; placement orders the rest',
  );
  const [a, b] = f.items;
  assert.equal(a!.start, now);
  assert.equal(a!.end, now + DAY / 2, '4 h at 8 h a day is half a day');
  assert.equal(a!.endHigh, now + (DAY / 2) * 1.5, 'the high end uses the 80th-percentile ratio');
  assert.equal(b!.start, a!.end);
  assert.equal(f.last, b!.endHigh);
});

test('F-170-T02: two queues run side by side; a step waits for its prerequisite on the other queue', () => {
  const nodes = [
    node('A', { placement: 1 }),
    node('B', { placement: 2 }),
    node('C', { placement: 3, dependsOn: ['alpha:B'] }),
  ];
  const f = forecast(nodes, { queues: 2, hoursPerDay: 8 }, flat, now);
  const by = Object.fromEntries(f.items.map((i) => [i.id, i]));
  assert.equal(by['alpha:A']!.queue, 1);
  assert.equal(by['alpha:B']!.queue, 2);
  assert.equal(by['alpha:B']!.start, now, 'B starts at once on the second queue');
  assert.equal(by['alpha:C']!.start, by['alpha:B']!.end, 'C starts when B lands');
});

test('B-282: a step never starts before its blocker, even one placed after it', () => {
  // A comes first in the committed order but waits on B; C is placed between them and waits on nothing.
  const nodes = [
    node('A', { placement: 1, dependsOn: ['alpha:B'] }),
    node('C', { placement: 2 }),
    node('B', { placement: 3 }),
  ];
  const f = forecast(nodes, { queues: 1, hoursPerDay: 8 }, flat, now);
  const by = Object.fromEntries(f.items.map((i) => [i.id, i]));
  assert.equal(by['alpha:B']!.start, now, 'the blocker takes the place of what waits on it');
  assert.equal(by['alpha:A']!.start, by['alpha:B']!.end, 'A starts when B lands');
  assert.equal(by['alpha:C']!.start, by['alpha:A']!.end, 'the rest keeps its order');
});

test('B-314: a Pinned step that waits on an unpinned one starts at its real forecast start, never now', () => {
  // P is pinned (the Timeline's Pinned row) and waits on Q, which is not; the row is drawn from P's start.
  const nodes = [node('P', { placement: 1, pinned: true, dependsOn: ['alpha:Q'] }), node('Q', { placement: 2 })];
  const f = forecast(nodes, { queues: 1, hoursPerDay: 8 }, flat, now);
  const by = Object.fromEntries(f.items.map((i) => [i.id, i]));
  assert.equal(by['alpha:P']!.pinned, true);
  assert.equal(by['alpha:Q']!.start, now, 'the prerequisite runs first');
  assert.equal(by['alpha:P']!.start, by['alpha:Q']!.end, 'the Pinned step starts when its prerequisite lands');
  assert.ok(by['alpha:P']!.start > now, 'not drawn from now');
});

test("F-170-T02: the owner's steps go into 30-minute evening sessions; a step with no estimate makes what follows 'at least'", () => {
  const nodes = [
    node('O1', { placement: 1, ownerKind: 'check', agentHours: 0, ownerHours: 0.25 }),
    node('O2', { placement: 2, ownerKind: 'check', agentHours: 0, ownerHours: 0.25 }),
    node('O3', { placement: 3, ownerKind: 'decision', agentHours: 0, ownerHours: 0.25 }),
    node('U', { placement: 4, agentHours: null, estimate: null, estimateMissing: true }),
    node('V', { placement: 5 }),
  ];
  const f = forecast(nodes, { queues: 1, hoursPerDay: 8 }, flat, now);
  const by = Object.fromEntries(f.items.map((i) => [i.id, i]));
  const evening = new Date(2030, 0, 7, SESSION_HOUR).getTime();
  assert.equal(by['alpha:O1']!.lane, 'owner');
  assert.equal(by['alpha:O1']!.start, evening);
  assert.equal(by['alpha:O2']!.start, evening, 'two 15-minute checks share one session');
  assert.equal(by['alpha:O3']!.start, evening + DAY, 'a full session spills to the next evening');
  assert.equal(by['alpha:U']!.atLeast, true);
  assert.equal(by['alpha:V']!.atLeast, true, 'the next step on the same queue is at least as late');
  assert.equal(isoDay(evening), '2030-01-07');
});

test('F-170-T02: speed and ratios are measured from the graph, with a stated fallback', () => {
  const closed = (id: string, est: number, actual: number, daysAgo: number) =>
    node(id, {
      state: 'done',
      agentHours: est,
      estimate: est,
      actualHours: actual,
      closedOn: new Date(now - daysAgo * DAY).toISOString(),
    });
  assert.deepEqual(measuredSpeed([closed('A', 2, 2, 1)], now), {
    hoursPerDay: 0.1,
    medianRatio: 1,
    highRatio: 1.5,
    samples: 1,
  });
  const many = [1, 1, 1, 2, 2, 2, 3, 3, 4, 4].map((r, i) => closed('S' + i, 2, 2 * r, 30));
  const s = measuredSpeed(many, now);
  assert.equal(s.hoursPerDay, null, 'nothing landed in the last 14 days');
  assert.equal(s.medianRatio, 2);
  assert.equal(s.highRatio, 4);
  assert.equal(s.samples, 10);
});

test('F-170-T03: the night queue takes a step only when it lands sooner, never an owner step; nights list what they run', () => {
  const nodes = [
    node('A', { placement: 1, agentHours: 4 }),
    node('B', { placement: 2, agentHours: 4 }),
    node('O', { placement: 3, ownerKind: 'check', agentHours: 0, ownerHours: 0.5 }),
  ];
  // One slow day queue (2 h a day) against a 6-hour night from 23:00.
  const f = forecast(nodes, { queues: 1, hoursPerDay: 2, night: { hours: 6, model: 'local' } }, flat, now);
  const by = Object.fromEntries(f.items.map((i) => [i.id, i]));
  assert.equal(by['alpha:A']!.queue, -1, 'A runs tonight: 23:00 to 03:00 beats two days');
  assert.equal(by['alpha:A']!.start, new Date(2030, 0, 7, 23).getTime());
  assert.equal(by['alpha:B']!.queue, -1, 'B too: 2 h left tonight and 2 h tomorrow night beat two days');
  assert.equal(by['alpha:B']!.end, new Date(2030, 0, 9, 1).getTime());
  assert.equal(by['alpha:O']!.queue, 0, 'an owner step never goes to the night');
  assert.deepEqual(f.nights, [
    { day: '2030-01-07', items: ['alpha:A', 'alpha:B'], hours: 6 },
    { day: '2030-01-08', items: ['alpha:B'], hours: 2 },
  ]);
  // Off, nothing runs at night.
  assert.deepEqual(forecast(nodes, { queues: 1, hoursPerDay: 2, night: null }, flat, now).nights, []);
});

test('F-170-T03: a session the owner confirmed keeps its day; the rest are proposed', () => {
  const nodes = [
    node('O1', { placement: 1, ownerKind: 'check', agentHours: 0, ownerHours: 0.25 }),
    node('O2', { placement: 2, ownerKind: 'check', agentHours: 0, ownerHours: 0.25 }),
  ];
  const f = forecast(nodes, { queues: 1, hoursPerDay: 8, confirmed: { 'alpha:O2': '2030-01-10' } }, flat, now);
  assert.deepEqual(f.sessions, [
    { day: '2030-01-07', items: ['alpha:O1'], minutes: 15, confirmed: false },
    { day: '2030-01-10', items: ['alpha:O2'], minutes: 15, confirmed: true },
  ]);
});

test('F-170-T30: a step kept at 09:00 starts at 09:00 on its day, in a session of its own; 19:00 stays the default', () => {
  const nodes = [
    node('O1', { placement: 1, ownerKind: 'check', agentHours: 0, ownerHours: 0.25 }),
    node('O2', { placement: 2, ownerKind: 'check', agentHours: 0, ownerHours: 0.25 }),
  ];
  const confirmed = { 'alpha:O1': '2030-01-10', 'alpha:O2': '2030-01-10' };
  const f = forecast(nodes, { queues: 1, hoursPerDay: 8, confirmed, times: { 'alpha:O1': '09:00' } }, flat, now);
  const by = Object.fromEntries(f.items.map((i) => [i.id, i]));
  assert.equal(by['alpha:O1']!.start, new Date(2030, 0, 10, 9, 0).getTime());
  assert.equal(by['alpha:O2']!.start, new Date(2030, 0, 10, 19, 0).getTime());
  assert.deepEqual(f.sessions, [
    { day: '2030-01-10', time: '09:00', items: ['alpha:O1'], minutes: 15, confirmed: true },
    { day: '2030-01-10', items: ['alpha:O2'], minutes: 15, confirmed: true },
  ]);
});

test('F-164-T37: the forecast day each open step can start, weekends counted, from the Timeline forecast', () => {
  const friday = new Date(2030, 0, 11, 9, 0).getTime();
  const nodes = [
    node('A', { placement: 1 }),
    node('B', { placement: 2, state: 'locked', agentHours: 2, dependsOn: ['alpha:A'] }),
    node('D', { state: 'done', placement: 0 }),
  ];
  const starts = startTimes(nodes, { queues: 1, hoursPerDay: 4 }, flat, friday);
  // A takes the whole Friday (4 h at 4 h a day); B starts on Saturday: weekends are working days.
  assert.equal(isoDay(starts.get('alpha:A')!), '2030-01-11');
  assert.equal(isoDay(starts.get('alpha:B')!), '2030-01-12');
  assert.equal(starts.has('alpha:D'), false, 'a done step has no start');
});

test('B-311: a step with a not-before day starts no earlier than it, holds nothing back, and ends its area after it', () => {
  const nodes = [node('A', { placement: 1, notBefore: '2030-01-11' }), node('B', { placement: 2 })];
  const f = forecast(nodes, { queues: 1, hoursPerDay: 24 }, flat, now);
  const by = Object.fromEntries(f.items.map((i) => [i.id, i]));
  const day = new Date(2030, 0, 11, SESSION_HOUR).getTime();
  assert.equal(by['alpha:A']!.start, day, 'starts that day at the session hour');
  assert.equal(by['alpha:B']!.start, now, 'the step after it on the queue is not held back');
  const area = { ref: 'alpha:misc', repo: 'alpha', id: 'misc', title: 'Misc', rank: 0, known: true };
  const [row] = areaForecast([{ ...area, done: 0, implemented: 0, open: 2, hoursLeft: 8 }], f);
  assert.ok(row!.end! >= day, 'the area ends no earlier than that day');
  // A past not-before day changes nothing.
  const past = forecast(
    [node('A', { placement: 1, notBefore: '2030-01-01' })],
    { queues: 1, hoursPerDay: 24 },
    flat,
    now,
  );
  assert.equal(past.items[0]!.start, now);
  // A step that depends on the waiting one starts only after it ends.
  const chain = forecast(
    [node('A', { placement: 1, notBefore: '2030-01-11' }), node('C', { placement: 2, dependsOn: ['alpha:A'] })],
    { queues: 1, hoursPerDay: 24 },
    flat,
    now,
  );
  const [a, c] = chain.items;
  assert.ok(c!.start >= a!.end && a!.end > day, 'the dependent waits for the waiting step');
});

test('F-170-T23: a step third in a one-queue order with two 4 h steps ahead starts 8 h ahead, not now', () => {
  const nodes = [node('A', { placement: 1 }), node('B', { placement: 2 }), node('C', { placement: 3 })];
  const starts = startTimes(nodes, { queues: 1, hoursPerDay: 24 }, flat, now);
  assert.equal(starts.get('alpha:C'), now + 8 * HOUR, 'no prerequisites, yet two steps run before it on the queue');
});

test("F-170-T23: an implemented step has no work left (work_graph's rule), so it takes no queue time before the next", () => {
  const nodes = [
    node('A', { placement: 1, status: 'implemented' }),
    node('B', { placement: 2, status: 'implemented' }),
    node('C', { placement: 3 }),
  ];
  const starts = startTimes(nodes, { queues: 1, hoursPerDay: 24 }, flat, now);
  assert.equal(starts.get('alpha:C'), now, 'the steps to verify ahead of it are finished work');
  assert.equal(starts.has('alpha:A'), false, 'a step to verify gets no start');
});

test("F-170-T17: one list of the owner's steps, each with its session: proposed, or kept by the owner", () => {
  const nodes = [
    node('O1', { placement: 1, ownerKind: 'check', agentHours: 0, ownerHours: 0.25 }),
    node('O2', { placement: 2, ownerKind: 'check', agentHours: 0, ownerHours: 0.25 }),
    node('A', { placement: 3 }),
  ];
  const confirmed = { 'alpha:O2': '2030-01-10' };
  const f = forecast(nodes, { queues: 1, hoursPerDay: 8, confirmed }, flat, now);
  assert.deepEqual(
    [...ownerSessions(f, confirmed)],
    [
      ['alpha:O1', { day: '2030-01-07', kept: false }],
      ['alpha:O2', { day: '2030-01-10', kept: true }],
    ],
  );
  assert.deepEqual(
    [...ownerSessions(f)].map(([, s]) => s.kept),
    [false, false],
    'nothing kept without confirmed days',
  );
});

test('F-170-T17: the forecast settings: the measured speed, one queue, then what the owner saved', () => {
  assert.deepEqual(forecastSettings(flat, {}), { queues: 1, hoursPerDay: flat.hoursPerDay ?? ASSUMED_HOURS_PER_DAY });
  assert.deepEqual(forecastSettings({ ...flat, hoursPerDay: null }, { queues: 2 }), {
    queues: 2,
    hoursPerDay: ASSUMED_HOURS_PER_DAY,
  });
  const confirmed = { 'alpha:O1': '2030-01-08' };
  assert.deepEqual(forecastSettings(flat, { confirmed }).confirmed, confirmed);
});

test('F-170-T09: the goal lands when its last open step lands (high end); none without a goal or its steps', () => {
  const nodes = [
    node('A', { placement: 1 }),
    node('B', { placement: 2, dependsOn: ['alpha:A'] }),
    node('C', { placement: 3 }),
  ];
  const f = forecast(nodes, { queues: 2, hoursPerDay: 8 }, flat, now);
  const end = (id: string) => f.items.find((i) => i.id === id)!.endHigh;
  assert.equal(goalLanding(f, { openSteps: ['alpha:A', 'alpha:B'] }), end('alpha:B'));
  assert.equal(goalLanding(f, { openSteps: ['alpha:Z'] }), null);
  assert.equal(goalLanding(f, null), null);
});

test('B-283: the forecast states the queues and the hours a day it uses', () => {
  const measured = { ...flat, hoursPerDay: 18.9 };
  assert.deepEqual(forecastBasis(flat, forecastSettings(flat, {})), {
    queues: 1,
    hoursPerDay: ASSUMED_HOURS_PER_DAY,
    totalPerDay: ASSUMED_HOURS_PER_DAY,
    source: 'assumed',
    measuredTotal: null,
    queuesRan: 1,
  });
  assert.equal(forecastBasis(measured, forecastSettings(measured, { queues: 3, hoursPerDay: 6 })).source, 'set');
  assert.equal(forecastBasis(measured, forecastSettings(measured, { queues: 3, hoursPerDay: 6 })).totalPerDay, 18);
});

// B-283-T02 (owner 2026-12-09, "B-283: yes, split"): replaces B-283-T01's "each queue at the full measured speed".
test('B-283-T02: the measured total is split between the queues that ran; N queues run N times that', () => {
  const landed = [node('L', { state: 'done', agentHours: 18.9 * 14, closedOn: new Date(now - DAY).toISOString() })];
  assert.equal(measuredSpeed(landed, now).hoursPerDay, 18.9, 'one queue ran: the whole total');
  const split = measuredSpeed(landed, now, 1.5);
  assert.equal(split.hoursPerDay, 12.6);
  assert.deepEqual(forecastBasis(split, forecastSettings(split, { queues: 2 })), {
    queues: 2,
    hoursPerDay: 12.6,
    totalPerDay: 25.2,
    source: 'measured',
    measuredTotal: 18.9,
    queuesRan: 1.5,
  });
});

test('F-166-T28: each area in the area order: steps done of all, hours left and the forecast end of its last step', () => {
  const nodes = [
    node('A1', { placement: 1, area: 'core' }),
    node('B1', { placement: 2, area: 'docs' }),
    node('A2', { placement: 3, area: 'core' }),
    node('O1', {
      placement: 4,
      area: 'docs',
      ownerKind: 'check',
      agentHours: 0,
      ownerHours: 0.25,
      dependsOn: ['alpha:B1'],
    }),
  ];
  const f = forecast(nodes, { queues: 1, hoursPerDay: 8 }, flat, now);
  const by = Object.fromEntries(f.items.map((i) => [i.id, i]));
  const area = (ref: string, done: number, open: number, hoursLeft: number) => ({
    rank: 0,
    ref,
    repo: 'alpha',
    id: ref.slice(6),
    title: 'Invented ' + ref.slice(6),
    known: true,
    done,
    implemented: 0,
    open,
    hoursLeft,
  });
  const rows = areaForecast(
    [area('alpha:docs', 1, 2, 4.25), area('alpha:core', 3, 2, 8), area('alpha:idle', 2, 0, 0)],
    f,
  );
  assert.deepEqual(
    rows.map((r) => [r.ref, r.done, r.total, r.percent, r.hoursLeft]),
    [
      ['alpha:docs', 1, 3, 33, 4.25],
      ['alpha:core', 3, 5, 60, 8],
      ['alpha:idle', 2, 2, 100, 0],
    ],
    'the given order, with done of all',
  );
  const [docs, core, idle] = rows;
  assert.equal(core!.end, by['alpha:A2']!.end, 'an area ends when its last step lands');
  assert.equal(core!.endHigh, by['alpha:A2']!.endHigh);
  assert.equal(core!.owner, false);
  assert.equal(docs!.end, by['alpha:O1']!.end, "the owner's session lands last in docs");
  assert.equal(docs!.owner, true, 'its end waits on an owner session');
  assert.equal(idle!.end, null, 'nothing open: no forecast end');
  // F-166-T39: an area starts when its first open step can start.
  assert.equal(core!.start, Math.min(by['alpha:A1']!.start, by['alpha:A2']!.start), 'its earliest step start');
  assert.equal(idle!.start, null, 'nothing open: no forecast start');
  const [verify] = areaForecast([{ ...area('alpha:core', 1, 2, 8), implemented: 5 }], f);
  assert.deepEqual(
    [verify!.done, verify!.implemented, verify!.total, verify!.percent],
    [1, 5, 8, 75],
    'F-166-T34: the total counts the implemented steps, and % done counts them finished as work_graph does',
  );
});

test('F-198-T04: areas grouped by macro-area, each macro-area with its subtotal; its end is the latest of its areas', () => {
  const area = (ref: string, done: number, total: number, hoursLeft: number, end: number | null) => ({
    ref,
    repo: ref.slice(0, ref.indexOf(':')),
    title: ref,
    done,
    implemented: 0,
    total,
    percent: Math.round((done / total) * 100),
    hoursLeft,
    start: end === null ? null : end - DAY,
    end,
    endHigh: end === null ? null : end + DAY,
    atLeast: false,
    owner: false,
  });
  const macro = new Map([
    ['alpha:core', 'ui-bricks'],
    ['alpha:docs', 'ops-security'],
    ['beta:core', 'ui-bricks'],
  ]);
  const groups = macroAreaForecast(
    [area('alpha:core', 1, 4, 6, now), area('alpha:docs', 2, 2, 0, null), area('beta:core', 1, 4, 2, now + DAY)],
    (ref) => macro.get(ref) ?? 'unmapped',
  );
  assert.deepEqual(
    groups.map((g) => [g.macro, g.areas.map((a) => a.ref)]),
    [
      ['ui-bricks', ['alpha:core', 'beta:core']],
      ['ops-security', ['alpha:docs']],
    ],
    'macro-areas in the order of their first area; areas keep their order',
  );
  const ui = groups[0]!.total;
  assert.deepEqual(
    [ui.done, ui.total, ui.percent, ui.hoursLeft, ui.end, ui.endHigh],
    [2, 8, 25, 8, now + DAY, now + 2 * DAY],
  );
  assert.equal(ui.start, now - DAY, 'F-166-T39: a macro-area starts with its earliest area');
  assert.equal(groups[1]!.total.start, null, 'nothing open: no start');
  assert.equal(groups[1]!.total.end, null, 'nothing open: no end');
});

test('F-170-T19: the work not yet on main: open steps whose PR is still open, and their agent hours', () => {
  const pr = (state: string) => [{ number: 7, state, ci: null }];
  const nodes = [
    node('A', { prs: pr('open'), agentHours: 2 }),
    node('B', { prs: [...pr('merged'), { number: 9, state: 'open', ci: 'success' }], agentHours: 1.5 }),
    node('C', { prs: pr('merged') }),
    node('D', { prs: pr('open'), state: 'done' }),
    node('E', { prs: pr('open'), agentHours: null, remainingHours: null }),
    node('F', { kind: 'record', prs: pr('open') }),
    node('G'),
  ];
  assert.deepEqual(openPrWork(nodes), { steps: ['alpha:A', 'alpha:B', 'alpha:E'], hours: 3.5, atLeast: true });
  assert.deepEqual(openPrWork([node('G')]), { steps: [], hours: 0, atLeast: false });
});

test('B-269: a kept session whose day passed with its step open is missed, and the step goes to the next free session', () => {
  const nodes = [
    node('O1', { placement: 1, ownerKind: 'check', agentHours: 0, ownerHours: 0.25 }),
    node('O2', { placement: 2, ownerKind: 'check', agentHours: 0, ownerHours: 0.25 }),
  ];
  // Today is 2030-01-07: O1 was kept for two days ago and is still open; O2 is kept for this evening.
  const confirmed = { 'alpha:O1': '2030-01-05', 'alpha:O2': '2030-01-07' };
  const f = forecast(nodes, { queues: 1, hoursPerDay: 8, confirmed }, flat, now);
  assert.deepEqual(f.sessions, [{ day: '2030-01-07', items: ['alpha:O1', 'alpha:O2'], minutes: 30, confirmed: false }]);
  assert.deepEqual(
    [...ownerSessions(f, confirmed)],
    [
      ['alpha:O1', { day: '2030-01-07', kept: false, missed: '2030-01-05' }],
      ['alpha:O2', { day: '2030-01-07', kept: true }],
    ],
  );
  // Kept again on a day still to come, it is no longer missed.
  const again = { ...confirmed, 'alpha:O1': '2030-01-09' };
  assert.deepEqual(
    ownerSessions(forecast(nodes, { queues: 1, hoursPerDay: 8, confirmed: again }, flat, now), again).get('alpha:O1'),
    {
      day: '2030-01-09',
      kept: true,
    },
  );
});

test('F-166-T33: with Show done off an area whose steps are all done or implemented is left out', () => {
  const a = (ref: string, done: number, implemented: number, total: number): AreaForecast => ({
    ref,
    repo: 'alpha',
    title: ref,
    done,
    implemented,
    total,
    percent: total ? Math.round(((done + implemented) / total) * 100) : 100,
    hoursLeft: 0,
    start: null,
    end: null,
    endHigh: null,
    atLeast: false,
    owner: false,
  });
  const areas = [
    a('alpha:open', 1, 0, 2),
    a('alpha:done', 2, 0, 2),
    a('alpha:verify', 1, 1, 2),
    a('alpha:empty', 0, 0, 0),
  ];
  assert.deepEqual(
    areasToShow(areas, false).map((x) => x.ref),
    ['alpha:open'],
  );
  assert.deepEqual(
    areasToShow(areas, true).map((x) => x.ref),
    ['alpha:open', 'alpha:done', 'alpha:verify', 'alpha:empty'],
  );
});

// B-337-T01: a value sort ordered the areas inside each macro-area but kept the macro-areas in their fixed order.
test('B-337-T01: a value sort orders the macro-areas by their subtotal and the areas inside by theirs; no end last', () => {
  const now = Date.parse('2026-12-01T09:00:00.000Z');
  const DAY = 86_400_000;
  const area = (ref: string, hoursLeft: number, end: number | null) => ({
    ref,
    repo: ref.slice(0, ref.indexOf(':')),
    title: ref,
    done: 1,
    implemented: 0,
    total: 2,
    percent: 50,
    hoursLeft,
    start: end === null ? null : end - DAY,
    end,
    endHigh: end === null ? null : end + DAY,
    atLeast: false,
    owner: false,
  });
  const macro = new Map([
    ['alpha:core', 'ui-bricks'],
    ['beta:core', 'ui-bricks'],
    ['alpha:docs', 'ops-security'],
    ['gamma:x', 'agents-models'],
    ['gamma:y', 'agents-models'],
  ]);
  const groups = macroAreaForecast(
    [
      area('alpha:core', 6, now),
      area('beta:core', 2, now + DAY),
      area('alpha:docs', 0, null),
      area('gamma:x', 3, now + 3 * DAY),
      area('gamma:y', 1, null),
    ],
    (ref) => macro.get(ref) ?? 'unmapped',
  );
  const order = (column: string | null, descending: boolean) =>
    sortAreaGroups(groups, column, descending).map((g) => [g.macro, ...g.areas.map((a) => a.ref)].join(' '));
  assert.deepEqual(order('hours', false), [
    'ops-security alpha:docs',
    'agents-models gamma:y gamma:x',
    'ui-bricks beta:core alpha:core',
  ]);
  assert.deepEqual(order('hours', true), [
    'ui-bricks alpha:core beta:core',
    'agents-models gamma:x gamma:y',
    'ops-security alpha:docs',
  ]);
  assert.deepEqual(
    order('end', false),
    ['ui-bricks alpha:core beta:core', 'agents-models gamma:x gamma:y', 'ops-security alpha:docs'],
    'no end (–) last',
  );
  assert.deepEqual(
    order('end', true),
    ['agents-models gamma:x gamma:y', 'ui-bricks beta:core alpha:core', 'ops-security alpha:docs'],
    'no end (–) last going down too',
  );
  assert.deepEqual(
    order('start', false),
    ['ui-bricks alpha:core beta:core', 'agents-models gamma:x gamma:y', 'ops-security alpha:docs'],
    'F-166-T39: Forecast start sorts by value too, no start last',
  );
  const fixed = ['ui-bricks alpha:core beta:core', 'ops-security alpha:docs', 'agents-models gamma:x gamma:y'];
  assert.deepEqual(order('area', false), fixed, 'a text column keeps the fixed order');
  assert.deepEqual(order(null, false), fixed, 'no sort keeps the fixed order');
  // B-340-T01: the Order column: ascending is the fixed order, descending reverses it, areas inside each macro-area too.
  assert.deepEqual(order('order', false), fixed, 'the Order column ascending');
  assert.deepEqual(
    order('order', true),
    ['agents-models gamma:y gamma:x', 'ops-security alpha:docs', 'ui-bricks beta:core alpha:core'],
    'the Order column descending',
  );
});

test('F-170-T29: a step is sure to start only when next in a queue free now whose hours left today cover it', () => {
  // now is 09:00: 15 h left today. At 24 h a day, A (4 h) is next in the free queue and lands at 13:00: sure.
  // B waits behind A, so it may wait: it stays "ready".
  const nodes = [node('A', { placement: 1 }), node('B', { placement: 2 })];
  const fast = forecast(nodes, { queues: 1, hoursPerDay: 24 }, flat, now);
  assert.deepEqual([...sureToStart(fast, 1, new Set(), now)], ['alpha:A']);
  // Two queues: both are next in a free queue.
  const two = forecast(nodes, { queues: 2, hoursPerDay: 24 }, flat, now);
  assert.deepEqual([...sureToStart(two, 2, new Set(), now)], ['alpha:A', 'alpha:B']);
  // At 4 h a day A needs the whole day and more: the queue's hours left today do not cover it.
  const slow = forecast(nodes, { queues: 1, hoursPerDay: 4 }, flat, now);
  assert.deepEqual([...sureToStart(slow, 1, new Set(), now)], [], 'it may wait until tomorrow');
  // A step an agent runs takes the one queue, wherever it sits in the order: nothing else is sure to start.
  const running = forecast([...nodes, node('R', { placement: 3 })], { queues: 1, hoursPerDay: 24 }, flat, now);
  assert.deepEqual([...sureToStart(running, 1, new Set(['alpha:R']), now)], [], 'the queue is busy');
  // A step with no estimate is never sure.
  const unknown = forecast([node('U', { estimateMissing: true })], { queues: 1, hoursPerDay: 24 }, flat, now);
  assert.deepEqual([...sureToStart(unknown, 1, new Set(), now)], []);
});

// F-170-T25 (owner 2026-12-14): each queue names its provider; a provider's weekly allowance in agent hours replaces
// hours a day; a provider with no landed work keeps today's speed; a plan upgrade raises the allowance for chosen weeks.
const known = { ...flat, allowances: { claude: { landed: 28, used: 40, weekHours: 70 } } };

test("F-170-T25: a queue's provider allowance replaces hours a day, shared by the queues on that provider", () => {
  const one = forecast([node('A', { placement: 1 })], { queues: 1, hoursPerDay: 2, providers: ['claude'] }, known, now);
  assert.equal(one.items[0]!.end, now + (4 / 10) * DAY, '70 h a week is 10 h a day, not the 2 set');
  const two = forecast(
    [node('A', { placement: 1 }), node('B', { placement: 2 })],
    { queues: 2, hoursPerDay: 2, providers: ['claude', 'claude'] },
    known,
    now,
  );
  assert.deepEqual(
    two.items.map((i) => i.end),
    [now + (4 / 5) * DAY, now + (4 / 5) * DAY],
    'two queues on one allowance get 5 h a day each',
  );
});

test('F-170-T25: a provider with no allowance known, or a queue with none named, keeps today speed', () => {
  for (const providers of [['codex'], [null], []] as const) {
    const f = forecast([node('A', { placement: 1 })], { queues: 1, hoursPerDay: 8, providers }, known, now);
    assert.equal(f.items[0]!.end, now + DAY / 2, JSON.stringify(providers));
  }
});

test('F-170-T25: a plan upgrade multiplies the allowance for the chosen weeks only', () => {
  const f = forecast(
    [node('A', { placement: 1, agentHours: 40, estimate: 40 })],
    {
      queues: 1,
      hoursPerDay: 2,
      providers: ['claude'],
      upgrade: { provider: 'claude', factor: 2, from: '2030-01-08', weeks: 1 },
    },
    known,
    now,
  );
  const midnight = new Date(2030, 0, 8).getTime();
  // 09:00 to midnight at 10 h a day is 6.25 h; the 33.75 h left run at 20 h a day.
  assert.equal(f.items[0]!.end, midnight + (33.75 / 20) * DAY);
  const other = forecast(
    [node('A', { placement: 1 })],
    {
      queues: 1,
      hoursPerDay: 2,
      providers: ['claude'],
      upgrade: { provider: 'codex', factor: 2, from: '2030-01-07', weeks: 1 },
    },
    known,
    now,
  );
  assert.equal(other.items[0]!.end, now + (4 / 10) * DAY, "another provider's upgrade changes nothing");
});

test("F-170-T25: the Timeline says each named queue's allowance, or that it is unknown and keeps hours a day", () => {
  const words = {
    tlAllowance: '{landed} h ÷ {used}% = {week} h a week, {h} h a day',
    tlAllowanceUnknown: 'allowance unknown, {h} h a day',
    tlUpgraded: '{p} ×{x} for {n} weeks from {from}',
  };
  assert.equal(allowanceText(known, { queues: 2, hoursPerDay: 3 }, now, words), '', 'no queue names a provider');
  assert.equal(
    allowanceText(
      known,
      {
        queues: 2,
        hoursPerDay: 3,
        providers: ['claude', 'codex'],
        upgrade: { provider: 'claude', factor: 2, from: '2030-02-01', weeks: 3 },
      },
      now,
      words,
    ),
    'Q1 claude: 28 h ÷ 40% = 70 h a week, 10 h a day · Q2 codex: allowance unknown, 3 h a day · claude ×2 for 3 weeks from 2030-02-01',
  );
});
